import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { menu } from "./menu.js";
import { buildPrompt } from "./prompt.js";
import { db } from "./firebase.js";
import { collection, addDoc, serverTimestamp } from "firebase/firestore";

dotenv.config();
const app = express();
app.use(cors());
app.use(express.json());

// Gemini Setup
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-3-flash" });

// Conversation memory
const sessions = {};

function getSession(id) {
  if (!sessions[id]) {
    sessions[id] = {
      history: [],
      order: {
        items: [],
        sides: [],
        size: "",
        crust: "",
        quantity: 1,
        deliveryType: "",
        address: "",
        phone: "",
        total: 0,
        confirmed: false,
      },
    };
  }
  return sessions[id];
}

// Calculate total amount based on order details
function calculateTotal(order) {
  let total = 0;
  for (const item of order.items) {
    const priceTable = menu.veg[item.name] || menu.nonVeg[item.name] || null;
    if (!priceTable || !priceTable[item.size]) continue;
    total += priceTable[item.size] * item.quantity;
  }
  order.sides.forEach((side) => {
    if (menu.sides[side]) total += menu.sides[side];
  });
  return total;
}

// Helpers: normalize and find menu items in free text
function normalize(s) {
  return (s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

function findMenuItemInText(text) {
  const found = [];
  const normText = normalize(text);
  const allItems = Object.keys(menu.veg).concat(Object.keys(menu.nonVeg));
  for (const name of allItems) {
    const nName = normalize(name);
    if (
      normText.includes(nName) ||
      nName.includes(normText) ||
      normText.includes(nName.slice(0, Math.min(6, nName.length)))
    ) {
      found.push(name);
    }
  }
  return found;
}

function parseOrderFromMessage(message, order) {
  if (!message || typeof message !== "string") return;
  const msg = message.toLowerCase();

  // Phone
  const phoneMatch = msg.match(/\b(\d{10})\b/);
  if (phoneMatch) order.phone = phoneMatch[1];

  // Address (simple heuristic: after "delivered to" or "to")
  const addrMatch =
    msg.match(/deliv(?:ered)? to\s+([^,]+)(?:,|$)/i) ||
    msg.match(/to\s+([^,]+)(?:,|$)/i);
  if (addrMatch) order.address = addrMatch[1].trim();

  // Crust
  const crusts = ["thin crust", "hand tossed", "cheese burst", "stuffed"];
  for (const c of crusts) if (msg.includes(c)) order.crust = c;

  // Size mapping
  const sizeMap = {
    large: "L",
    l: "L",
    medium: "M",
    m: "M",
    regular: "R",
    r: "R",
  };
  let sizeFound = null;
  for (const key of Object.keys(sizeMap))
    if (msg.includes(key)) {
      sizeFound = sizeMap[key];
      break;
    }

  // Quantity: pick explicit number before item, or first number in message
  const numMatch = msg.match(
    /(\d+)\s*(?:x|\b)?\s*(?:large|medium|regular|l|m|r)?/i
  );
  const defaultQty = numMatch ? parseInt(numMatch[1], 10) : 1;

  // Find menu items mentioned
  const foundNames = findMenuItemInText(message);
  if (foundNames.length) {
    for (const name of foundNames) {
      const qty = defaultQty || 1;
      const size = sizeFound || "M";
      // Avoid duplicates: if same item exists, increase quantity
      const existing = order.items.find(
        (it) => it.name === name && it.size === size && it.crust === order.crust
      );
      if (existing) existing.quantity += qty;
      else
        order.items.push({
          name,
          size,
          crust: order.crust || "",
          quantity: qty,
        });
    }
  }

  // Sides
  const sideNames = Object.keys(menu.sides || {});
  for (const s of sideNames)
    if (msg.includes(s.toLowerCase())) order.sides.push(s);
  if (
    msg.includes("no side") ||
    msg.includes("no sides") ||
    msg.includes("without side")
  )
    order.sides = [];

  // Delivery type
  if (msg.includes("pickup") || msg.includes("pick up"))
    order.deliveryType = "pickup";
  else if (
    msg.includes("deliver") ||
    msg.includes("delivered") ||
    msg.includes("delivery")
  )
    order.deliveryType = "delivery";

  // Update total
  order.total = calculateTotal(order);
}

// Base Route
app.get("/", (req, res) => {
  res.send("Chat bot is running");
});

// Chat Route
app.post("/chat", async (req, res) => {
  const { message, sessionId = "default" } = req.body;
  const session = getSession(sessionId);
  const order = session.order;

  // Try to extract order details directly from the user's message
  try {
    parseOrderFromMessage(message, order);
  } catch (e) {
    console.warn("Order parsing failed:", e);
  }

  const prompt = buildPrompt(session, message, menu);

  try {
    const modelResponse = await model.generateContent(prompt);
    const reply = modelResponse.response.text();

    session.history.push(`User: ${message}`);
    session.history.push(`Assistant: ${reply}`);

    // If user confirms order
    //     if (message.toLowerCase().includes("confirm")) {
    //       const total = calculateTotal(order);
    //       order.total = total;
    //       order.confirmed = true;

    //       await addDoc(collection(db, "orders"), {
    //         sessionId,
    //         order,
    //         timestamp: serverTimestamp(),
    //       });

    //       return res.json({
    //         reply: `
    // 🎉 *ORDER CONFIRMED!* 🍕
    // --------------------------------
    // 🧾 *Order Details*
    // ${order.items.map((i) => `• ${i.quantity}x ${i.size} ${i.name}`).join("\n")}

    // 🥤 Sides: ${order.sides.join(", ") || "None"}
    // 💸 Total Bill: *₹${total}*

    // 🚚 Delivering to: ${order.address}
    // 📞 Contact: ${order.phone}

    // Thank you for choosing Domino's! 🙏
    // --------------------------------
    //         `,
    //       });
    //     }
    if (message.toLowerCase().includes("confirm")) {
      const order = session.order;
      const total = calculateTotal(order);
      order.total = total;
      order.confirmed = true;

      // 🧹 Clean data for Firestore
      const cleanOrder = JSON.parse(
        JSON.stringify(order, (key, value) => {
          if (value === "" || value === undefined) return undefined;
          return value;
        })
      );

      console.log("💾 Saving order to Firebase:", cleanOrder);

      try {
        console.log(
          "🚨 ORDER SENDING TO FIRESTORE:",
          JSON.stringify(cleanOrder, null, 2)
        );
        console.log("FULL REQUEST:", {
          sessionId,
          order: cleanOrder,
          createdAt: new Date().toISOString(),
        });

        await addDoc(collection(db, "orders"), {
          sessionId: sessionId || "default",
          order: cleanOrder,
          createdAt: new Date().toISOString(),
        });

        return res.json({
          reply: `🎉 Order Confirmed & Saved!\nTotal: ₹${total}`,
        });
      } catch (err) {
        console.error("🔥 FIREBASE ERROR:", err);
        return res
          .status(500)
          .json({ error: "Error saving order to Firebase" });
      }
    }

    return res.json({ reply });
  } catch (error) {
    console.error("❌ ERROR:", error);
    res.status(500).json({ error: "Error processing request" });
  }
});

app.listen(process.env.PORT || 5000, () => {
  console.log(
    `🚀 SERVER ONLINE → http://localhost:${process.env.PORT || 5000}`
  );
});

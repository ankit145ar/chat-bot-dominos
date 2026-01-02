import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import axios from "axios";
import "./App.css";
import { useRef } from "react";
import { useEffect } from "react";

const API_URL = process.env.REACT_APP_API_URL || "http://localhost:5000/chat";

function App() {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const bottomRef = useRef(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const sendMessage = async () => {
    if (!input.trim()) return;

    const userMsg = { sender: "user", text: input };
    setMessages([...messages, userMsg]);
    setInput("");

    try {
      const res = await axios.post(API_URL, {
        message: input,
        sessionId: "user123", // or generate uuid
      });

      const botMsg = { sender: "bot", text: res.data.reply };
      setMessages((prev) => [...prev, botMsg]);
    } catch (error) {
      setMessages((prev) => [
        ...prev,
        { sender: "bot", text: "⚠️ Server error. Try again." },
      ]);
    }
  };

  return (
    <div className="app-container">
      <h1>🍕 Domino's Chat Assistant</h1>

      <div className="chat-box">
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.sender}`}>
            <ReactMarkdown>{m.text}</ReactMarkdown>
          </div>
        ))}
      </div>
      <div ref={bottomRef}></div>

      <div className="input-box">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Type your message..."
          onKeyDown={(e) => e.key === "Enter" && sendMessage()}
        />
        <button onClick={sendMessage}>Send</button>
      </div>
    </div>
  );
}

export default App;

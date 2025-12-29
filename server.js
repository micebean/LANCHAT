const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { open } = require("sqlite");
const sqlite3 = require("sqlite3");

const app = express();
app.use(express.json());
app.use(express.static("public"));
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 1e8, // 将限制提升至 10MB (1e7 bytes)
});

const SECRET_KEY = "grad_student_secret_123";
let db;

// --- 数据库初始化 ---
(async () => {
  db = await open({ filename: "./chat.db", driver: sqlite3.Database });
  await db.exec(`
        CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT UNIQUE, password TEXT);
        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sender_id TEXT, sender_name TEXT, receiver_id TEXT,
            content TEXT, msg_type TEXT, chat_type TEXT, time TEXT
        );
    `);
  console.log("✅ SQLite 数据库已就绪");
})();

// --- API 路由 ---
app.post("/api/register", async (req, res) => {
  try {
    const { username, password } = req.body;
    const hashed = await bcrypt.hash(password, 10);
    await db.run(
      "INSERT INTO users (id, username, password) VALUES (?, ?, ?)",
      ["uid_" + Date.now(), username, hashed]
    );
    res.json({ msg: "注册成功" });
  } catch (e) {
    res.status(400).json({ msg: "用户已存在" });
  }
});

app.post("/api/login", async (req, res) => {
  const { username, password } = req.body;
  const user = await db.get("SELECT * FROM users WHERE username = ?", [
    username,
  ]);
  if (user && (await bcrypt.compare(password, user.password))) {
    const token = jwt.sign({ username, userId: user.id }, SECRET_KEY);
    res.json({ token, username, userId: user.id });
  } else {
    res.status(401).json({ msg: "失败" });
  }
});

// --- Socket 逻辑 ---
let onlineUsers = {};

io.on("connection", (socket) => {
  io.emit("update count", io.engine.clientsCount);
  socket.on("user joined", (data) => {
    socket.userId = data.userId;
    socket.username = data.username;
    onlineUsers[socket.id] = { username: data.username, userId: data.userId };
    io.emit("user list", onlineUsers);
    io.emit("update count", io.engine.clientsCount);
  });

  // 拉取历史
  socket.on("get history", async (query) => {
    let rows;
    if (query.chatType === "public") {
      rows = await db.all(
        'SELECT * FROM messages WHERE chat_type = "public" ORDER BY id DESC LIMIT 50'
      );
    } else {
      rows = await db.all(
        `
                SELECT * FROM messages WHERE chat_type = "private" 
                AND ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
                ORDER BY id DESC LIMIT 50`,
        [socket.userId, query.targetUserId, query.targetUserId, socket.userId]
      );
    }
    socket.emit("history data", rows.reverse());
  });

  socket.on("send message", async (data) => {
    // 保存到数据库
    // 在 socket.on('send message') 中，确保保存了 msg_type
    await db.run(
      `INSERT INTO messages (sender_id, sender_name, receiver_id, content, msg_type, chat_type, time) 
    VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        socket.userId,
        data.user,
        data.receiverId,
        data.content,
        data.msgType || "image",
        data.chatType,
        data.time,
      ]
    );

    const outData = { ...data, fromUserId: socket.userId };
    if (data.chatType === "public") {
      socket.broadcast.emit("receive message", outData);
    } else {
      // 私聊转发给目标 SocketId
      io.to(data.targetSocketId).emit("receive message", outData);
    }
  });

  socket.on("disconnect", () => {
    delete onlineUsers[socket.id];
    io.emit("user list", onlineUsers);
    io.emit("update count", io.engine.clientsCount);
  });
});

server.listen(3000, "0.0.0.0", () =>
  console.log("🚀 Server running at http://localhost:3000")
);

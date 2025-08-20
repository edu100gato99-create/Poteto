import TelegramBot from "node-telegram-bot-api";
import { makeConnection } from "@viniciusgdr/blaze";

// ====== ENV ======
const TOKEN  = process.env.TELEGRAM_TOKEN;
const CHAT_ID = Number(process.env.CHAT_ID || 0);
if (!TOKEN || !CHAT_ID) {
  console.error("❌ Faltam TELEGRAM_TOKEN e/ou CHAT_ID");
  process.exit(1);
}

// ====== TELEGRAM ======
const bot = new TelegramBot(TOKEN, { polling: true });
bot.on("polling_error", e => console.log("polling_error:", e?.message || e));

let running = false;
const sent = [];
const AUTODELETE_SEC = 3600;

const keyboard = {
  reply_markup: {
    keyboard: [
      [{ text: "▶️ Iniciar" }, { text: "⏹ Parar" }],
      [{ text: "🧹 Limpar" }]
    ],
    resize_keyboard: true
  }
};

async function send(text) {
  try {
    const m = await bot.sendMessage(CHAT_ID, text, keyboard);
    sent.push({ id: m.message_id, ts: Math.floor(Date.now()/1000) });
  } catch (e) { console.log("send err:", e?.message || e); }
}

setInterval(() => {
  const now = Math.floor(Date.now()/1000);
  for (let i = sent.length - 1; i >= 0; i--) {
    if (now - sent[i].ts >= AUTODELETE_SEC) {
      bot.deleteMessage(CHAT_ID, sent[i].id).catch(()=>{});
      sent.splice(i, 1);
    }
  }
}, 30000);

bot.on("message", async (msg) => {
  const t = (msg.text || "").trim();
  if (t === "/start") return bot.sendMessage(CHAT_ID, "🤖 Pronto! Use os botões abaixo.", keyboard);
  if (t === "▶️ Iniciar") { running = true;  return send("✅ Sinais INICIADOS"); }
  if (t === "⏹ Parar")   { running = false; return send("🛑 Sinais PARADOS"); }
  if (t === "🧹 Limpar") {
    for (const s of [...sent]) await bot.deleteMessage(CHAT_ID, s.id).catch(()=>{});
    sent.length = 0;
    return send("🧽 Limpeza concluída.");
  }
});

// ====== ESTRATÉGIA ======
const fortesSet = new Set([5, 7, 8, 9, 12]);
const HISTORY_MAX = 400;
const history = [];       // [{roll,color,ts}]
const pendingWhites = []; // {id, idx, hour, minute, ts, completed, predictions[]}
const minutePredMap = new Map(); // minute -> Set(whiteIds)
let whiteSeq = 0;
const pad2 = n => n.toString().padStart(2, "0");

function combosFromFour(minute, nums) {
  const vals = nums.filter(n => n !== 0 && Number.isFinite(n));
  const out = [];
  const push = arr => {
    const sum = arr.reduce((a,b)=>a+b,0);
    out.push({ label: `${minute}+${arr.join("+")}`, minute: (minute + sum) % 60 });
  };
  for (let i=0;i<vals.length;i++) push([vals[i]]);
  for (let i=0;i<vals.length;i++)
    for (let j=i+1;j<vals.length;j++) push([vals[i], vals[j]]);
  for (let i=0;i<vals.length;i++)
    for (let j=i+1;j<vals.length;j++)
      for (let k=j+1;k<vals.length;k++) push([vals[i], vals[j], vals[k]]);
  if (vals.length === 4) push(vals);
  const seen = new Set();
  return out.filter(c => !seen.has(`${c.minute}:${c.label}`) && (seen.add(`${c.minute}:${c.label}`), true));
}

function signalStrength(distance, minuteHit) {
  const base = fortesSet.has(distance) ? "🔥 Forte" : "Sinal";
  const set = minutePredMap.get(minuteHit);
  if (set && set.size >= 2) return "⚡ Muito Forte";
  return base;
}

function onTick(raw) {
  const roll = Number(raw.roll);            // 0 = branco
  const ts = new Date(raw.created_at || raw.rolled_at || Date.now());

  history.unshift({ roll, color: Number(raw.color), ts });
  if (history.length > HISTORY_MAX) history.pop();

  // completar janelas (2 pós) dos brancos pendentes
  for (const w of pendingWhites) {
    if (!w.completed) {
      const after1 = history[w.idx - 1];
      const after2 = history[w.idx - 2];
      if (after1 && after2) {
        w.completed = true;
        const before1 = history[w.idx + 1]?.roll ?? null;
        const before2 = history[w.idx + 2]?.roll ?? null;
        const windowNums = [before2, before1, after1.roll, after2.roll].filter(x => x !== null);
        w.predictions = combosFromFour(w.minute, windowNums);

        for (const p of w.predictions) {
          if (!minutePredMap.has(p.minute)) minutePredMap.set(p.minute, new Set());
          minutePredMap.get(p.minute).add(w.id);
        }
      }
    }
  }

  // validar minuto atual
  const nowMinute = ts.getMinutes();
  for (const w of pendingWhites) {
    if (!w.completed || !w.predictions) continue;
    const hits = w.predictions.filter(p => p.minute === nowMinute);
    if (hits.length) {
      const distance = w.idx;
      const labels = hits.map(h => h.label).slice(0, 6).join(" | ");
      const text =
        `⚪ Sinal Detectado\n` +
        `🕐 Branco às ${pad2(w.hour)}:${pad2(w.minute)}\n` +
        `🔢 Combinações: ${labels}\n` +
        `🎯 Minuto alvo: ${pad2(nowMinute)}\n` +
        `📏 Distância: ${distance} casas\n` +
        `⭐ Força: ${signalStrength(distance, nowMinute)}`;
      if (running) send(text);
    }
  }

  // novo branco
  if (roll === 0) {
    const m = ts.getMinutes(), h = ts.getHours();
    pendingWhites.push({ id: ++whiteSeq, idx: 0, hour: h, minute: m, ts, completed: false, predictions: [] });
    if (running) send(`⚪ Branco detectado em ${pad2(h)}:${pad2(m)}. Montando janela…`);
  }

  // reindexar e limpar
  for (const w of pendingWhites) w.idx++;
  while (pendingWhites.length && pendingWhites[0].idx > 200) {
    const old = pendingWhites.shift();
    if (old?.predictions) {
      for (const p of old.predictions) {
        const set = minutePredMap.get(p.minute);
        if (set) { set.delete(old.id); if (!set.size) minutePredMap.delete(p.minute); }
      }
    }
  }
}

// ====== CONEXÃO WEBSOCKET BLAZE ======
function startBlaze() {
  const conn = makeConnection({ type: "doubles", cacheIgnoreRepeatedEvents: true });
  let ticks = 0;
  conn.ev.on("double.tick", msg => { ticks++; if (ticks % 30 === 0) console.log("ticks:", ticks); onTick(msg); });
  conn.ev.on("close", ({ code, reconnect }) => console.log("WS close", code, "reconnect?", reconnect));
}

startBlaze();
send("🤖 Bot pronto. Use ▶️ Iniciar / ⏹ Parar / 🧹 Limpar").catch(()=>{});

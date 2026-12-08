"""
KRISH ALL-IN-ONE BOT
Quotly + Poll + Ranking + Games + AutoDelete + Keywords
"""
import os
import io
import re
import json
import random
import logging
from pathlib import Path
from datetime import datetime

from dotenv import load_dotenv
from PIL import Image, ImageDraw, ImageFont

from telegram import (
    Update, InlineKeyboardButton, InlineKeyboardMarkup,
    Poll, ChatPermissions
)
from telegram.ext import (
    Application, CommandHandler, MessageHandler,
    ContextTypes, filters, PollAnswerHandler
)
from telegram.error import TelegramError

load_dotenv()
BOT_TOKEN = os.getenv("BOT_TOKEN")

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# ═══════════════════════════════════════════════
# DATABASE (JSON file — simple, no setup)
# ═══════════════════════════════════════════════
DB_FILE = Path("botdata.json")

def load_db():
    if DB_FILE.exists():
        return json.loads(DB_FILE.read_text())
    return {"ranks": {}, "kw": {}, "polls": {}, "ad": {}}

def save_db(db):
    DB_FILE.write_text(json.dumps(db, indent=2))

# ═══════════════════════════════════════════════
# 1. QUOTLY — /q
# ═══════════════════════════════════════════════
COLORS = ["#1a1a2e", "#16213e", "#0f3460", "#533483", "#2d4059", "#222831"]

async def q_command(update: Update, context: ContextTypes.DEFAULT_TYPE):
    msg = update.message
    if not msg.reply_to_message:
        await msg.reply_text("❌ Kisi message ko reply karke /q bhejo")
        return

    src = msg.reply_to_message
    text = src.text or src.caption or "[media]"
    name = src.from_user.full_name if src.from_user else "Unknown"

    # color pick
    color = random.choice(COLORS)
    if context.args:
        arg = context.args[0].lower()
        if arg in ("random", "r"):
            color = random.choice(COLORS)
        elif re.match(r"^#?[0-9a-f]{6}$", arg):
            color = arg if arg.startswith("#") else f"#{arg}"

    # image banao
    try:
        img = Image.new("RGB", (800, 400), color)
        draw = ImageDraw.Draw(img)
        try:
            font_big = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 28)
            font_small = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 22)
        except Exception:
            font_big = ImageFont.load_default()
            font_small = ImageFont.load_default()

        draw.text((40, 40), name, fill="white", font=font_big)
        # wrap text
        words = text.split()
        lines, line = [], ""
        for w in words:
            test = (line + " " + w).strip()
            if len(test) > 45:
                lines.append(line)
                line = w
            else:
                line = test
        if line:
            lines.append(line)

        y = 120
        for ln in lines[:8]:
            draw.text((40, y), ln, fill="white", font=font_small)
            y += 34

        buf = io.BytesIO()
        img.save(buf, format="PNG")
        buf.seek(0)
        await msg.reply_photo(photo=buf, caption="✨ Quote by KRISH BOT")
    except Exception as e:
        logger.error(f"quotly: {e}")
        await msg.reply_text("❌ Quote banane mein error aaya")

# ═══════════════════════════════════════════════
# 2. POLL / VOTE — /poll
# ═══════════════════════════════════════════════
async def poll_command(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """
    /poll Question? | Option1 | Option2 | Option3
    """
    if not context.args:
        await update.message.reply_text(
            "Usage: `/poll Question? | Option1 | Option2`\n"
            "Example: `/poll Best color? | Red | Blue | Green`",
            parse_mode="Markdown"
        )
        return

    raw = " ".join(context.args)
    parts = [p.strip() for p in raw.split("|") if p.strip()]
    if len(parts) < 3:
        await update.message.reply_text("❌ Kam se kam 2 options chahiye (| se alag karo)")
        return

    question = parts[0]
    options = parts[1:11]  # max 10

    try:
        await update.message.reply_poll(
            question=question,
            options=options,
            is_anonymous=False,
            allows_multiple_answers=False,
        )
    except TelegramError as e:
        await update.message.reply_text(f"❌ Poll fail: {e.message}")

async def poll_answer(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """Vote count real-time record"""
    db = load_db()
    ans = update.poll_answer
    poll_id = ans.poll_id
    user_id = str(ans.user.id)
    if not ans.option_ids:
        return
    choice = ans.option_ids[0]
    db["polls"].setdefault(poll_id, {})[user_id] = choice
    save_db(db)

# ═══════════════════════════════════════════════
# 3. RANKING — /rank + auto message count
# ═══════════════════════════════════════════════
async def count_message(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not update.message or not update.effective_chat:
        return
    if update.effective_chat.type not in ("group", "supergroup"):
        return
    if update.message.from_user and update.message.from_user.is_bot:
        return

    db = load_db()
    gid = str(update.effective_chat.id)
    uid = str(update.message.from_user.id)
    name = update.message.from_user.full_name
    db["ranks"].setdefault(gid, {}).setdefault(uid, {"name": name, "score": 0})
    db["ranks"][gid][uid]["score"] += 1
    db["ranks"][gid][uid]["name"] = name
    save_db(db)

async def rank_command(update: Update, context: ContextTypes.DEFAULT_TYPE):
    db = load_db()
    gid = str(update.effective_chat.id)
    group = db["ranks"].get(gid, {})
    if not group:
        await update.message.reply_text("📊 Abhi tak koi message nahi. Chat karo!")
        return

    sorted_users = sorted(group.items(), key=lambda x: x[1]["score"], reverse=True)
    medals = ["🥇", "🥈", "🥉"]
    lines = ["🏆 **GROUP RANKING** 🏆\n"]
    for i, (uid, d) in enumerate(sorted_users[:15], 1):
        medal = medals[i-1] if i <= 3 else f"#{i}"
        lines.append(f"{medal} {d['name']} — {d['score']} msgs")

    await update.message.reply_text("\n".join(lines), parse_mode="Markdown")

# ═══════════════════════════════════════════════
# 4. GAMES — /dice, /truth, /dare, /joke
# ═══════════════════════════════════════════════
TRUTHS = ["Tumhara sabse bada secret kya hai?", "Kisi ko secretly pasand karte ho?",
          "Aaj tak ka sabse embarrassing moment?", "Phone mein sabse weird photo?",
          "Kabhi kisi ka lunch chura ke khaya?"]
DARES = ["Agli 5 messages emoji ke saath bhejo 😎", "Apna favourite song gao voice mein",
         "Kisi dost ko compliment do", "Apni purani photo bhejo",
         "10 baar apna naam ulta likho"]
JOKES = ["Teacher: Homework kahan hai? Me: Woh bhi homework tha?",
         "Doctor: Aapko roz subah 5 km daudna hai. Me: Ghar se hospital kaise aau?",
         "WiFi aur rishtedaar mein kya common? Dono signal dete hain par kaam nahi karte.",
         "Paisa ped par nahi ugta... isiliye ATM ke paas jaata hoon.",
         "Meri wallet aur mere sapne dono same size ke hain — dono khaali."]

async def dice(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await update.message.reply_dice(emoji="🎲")

async def truth(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await update.message.reply_text(f"💭 **Truth:** {random.choice(TRUTHS)}", parse_mode="Markdown")

async def dare(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await update.message.reply_text(f"😈 **Dare:** {random.choice(DARES)}", parse_mode="Markdown")

async def joke(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await update.message.reply_text(f"😄 {random.choice(JOKES)}")

# ═══════════════════════════════════════════════
# 5. KEYWORD AUTO-REPLY — /kwadd, /kwdel, /kwlist
# ═══════════════════════════════════════════════
async def kwadd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    raw = " ".join(context.args) if context.args else ""
    if "|" not in raw:
        await update.message.reply_text("Usage: `/kwadd word | reply`", parse_mode="Markdown")
        return
    word, reply = [x.strip() for x in raw.split("|", 1)]
    if not word or not reply:
        await update.message.reply_text("❌ Both parts required")
        return
    db = load_db()
    gid = str(update.effective_chat.id)
    db["kw"].setdefault(gid, {})[word.lower()] = reply
    save_db(db)
    await update.message.reply_text(f"✅ Keyword added: `{word}`", parse_mode="Markdown")

async def kwdel(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not context.args:
        await update.message.reply_text("Usage: /kwdel word")
        return
    db = load_db()
    gid = str(update.effective_chat.id)
    word = context.args[0].lower()
    if word in db["kw"].get(gid, {}):
        del db["kw"][gid][word]
        save_db(db)
        await update.message.reply_text(f"🗑 Deleted: `{word}`", parse_mode="Markdown")
    else:
        await update.message.reply_text("❌ Keyword nahi mila")

async def kwlist(update: Update, context: ContextTypes.DEFAULT_TYPE):
    db = load_db()
    gid = str(update.effective_chat.id)
    kws = db["kw"].get(gid, {})
    if not kws:
        await update.message.reply_text("📋 Koi keyword nahi")
        return
    lines = ["📋 **Keywords:**"] + [f"• `{k}` → {v[:40]}" for k, v in kws.items()]
    await update.message.reply_text("\n".join(lines), parse_mode="Markdown")

async def kw_reply(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not update.message or not update.message.text:
        return
    if update.effective_chat.type not in ("group", "supergroup"):
        return
    db = load_db()
    gid = str(update.effective_chat.id)
    kws = db["kw"].get(gid, {})
    low = update.message.text.lower()
    for word, reply in kws.items():
        if word in low:
            await update.message.reply_text(reply)
            break

# ═══════════════════════════════════════════════
# 6. AUTODELETE — /autodelete
# ═══════════════════════════════════════════════
async def autodelete(update: Update, context: ContextTypes.DEFAULT_TYPE):
    try:
        m = await context.bot.get_chat_member(
            update.effective_chat.id, update.effective_user.id)
        if m.status not in ("administrator", "creator"):
            await update.message.reply_text("❌ Admin only")
            return
    except TelegramError:
        await update.message.reply_text("❌ Permission check fail")
        return

    if not context.args:
        db = load_db()
        gid = str(update.effective_chat.id)
        st = db["ad"].get(gid, {"links": False, "edited": False})
        await update.message.reply_text(
            f"⚙️ **AutoDelete**\n"
            f"Links: {'ON' if st.get('links') else 'OFF'}\n"
            f"Edited: {'ON' if st.get('edited') else 'OFF'}\n\n"
            f"Usage: `/autodelete links on` ya `/autodelete edited on`",
            parse_mode="Markdown")
        return

    if len(context.args) < 2:
        await update.message.reply_text("Usage: /autodelete links|edited on|off")
        return

    what = context.args[0].lower()
    state = context.args[1].lower() == "on"
    if what not in ("links", "edited"):
        await update.message.reply_text("❌ Sirf 'links' ya 'edited'")
        return

    db = load_db()
    gid = str(update.effective_chat.id)
    db["ad"].setdefault(gid, {})[what] = state
    save_db(db)
    await update.message.reply_text(f"✅ {what}: {'ON' if state else 'OFF'}")

URL_RE = re.compile(r"(https?://\S+|t\.me/\S+|www\.\S+)", re.I)

async def ad_check(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not update.message or update.effective_chat.type not in ("group", "supergroup"):
        return
    db = load_db()
    gid = str(update.effective_chat.id)
    st = db["ad"].get(gid, {})
    text = update.message.text or update.message.caption or ""
    if st.get("links") and URL_RE.search(text):
        try:
            await update.message.delete()
        except TelegramError:
            pass

async def ad_edited(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not update.edited_message:
        return
    db = load_db()
    gid = str(update.effective_chat.id)
    if db["ad"].get(gid, {}).get("edited"):
        try:
            await update.edited_message.delete()
        except TelegramError:
            pass

# ═══════════════════════════════════════════════
# 7. START + HELP
# ═══════════════════════════════════════════════
async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await update.message.reply_text(
        "👑 **KRISH ALL-IN-ONE BOT** 👑\n\n"
        "**Commands:**\n"
        "🎨 `/q` — Quote banao (kisi message ko reply karke)\n"
        "📊 `/poll Q? | A | B` — Poll banao\n"
        "🏆 `/rank` — Group ranking dekho\n"
        "🎲 `/dice` — Dice roll\n"
        "💭 `/truth` — Truth question\n"
        "😈 `/dare` — Dare challenge\n"
        "😄 `/joke` — Random joke\n"
        "🔑 `/kwadd word | reply` — Auto-reply add\n"
        "🗑 `/kwdel word` — Auto-reply delete\n"
        "📋 `/kwlist` — Auto-reply list\n"
        "⚙️ `/autodelete` — Auto delete setup\n\n"
        "**Bas chat karo — main reply dunga!**",
        parse_mode="Markdown")

async def help_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await start(update, context)

# ═══════════════════════════════════════════════
# MAIN
# ═══════════════════════════════════════════════
def main():
    if not BOT_TOKEN:
        print("❌ BOT_TOKEN .env mein nahi hai!")
        return

    app = Application.builder().token(BOT_TOKEN).build()

    app.add_handler(CommandHandler("start", start))
    app.add_handler(CommandHandler("help", help_cmd))
    app.add_handler(CommandHandler("q", q_command))
    app.add_handler(CommandHandler("quote", q_command))
    app.add_handler(CommandHandler("poll", poll_command))
    app.add_handler(CommandHandler("rank", rank_command))
    app.add_handler(CommandHandler("dice", dice))
    app.add_handler(CommandHandler("truth", truth))
    app.add_handler(CommandHandler("dare", dare))
    app.add_handler(CommandHandler("joke", joke))
    app.add_handler(CommandHandler("kwadd", kwadd))
    app.add_handler(CommandHandler("kwdel", kwdel))
    app.add_handler(CommandHandler("kwlist", kwlist))
    app.add_handler(CommandHandler("autodelete", autodelete))

    app.add_handler(PollAnswerHandler(poll_answer))

    app.add_handler(MessageHandler(
        filters.UpdateType.EDITED & filters.ChatType.GROUPS, ad_edited))

    app.add_handler(MessageHandler(
        filters.ChatType.GROUPS & ~filters.UpdateType.EDITED,
        ad_check), group=1)
    app.add_handler(MessageHandler(
        filters.ChatType.GROUPS & ~filters.UpdateType.EDITED,
        kw_reply), group=2)
    app.add_handler(MessageHandler(
        filters.ChatType.GROUPS & ~filters.UpdateType.EDITED & filters.TEXT,
        count_message), group=3)

    print("🤖 Bot chalu ho gaya! Telegram mein /start bhejo.")
    app.run_polling(allowed_updates=["message", "edited_message", "poll_answer"])


if __name__ == "__main__":
    main()

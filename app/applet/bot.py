import os
import json
import logging
from datetime import datetime
from pathlib import Path
from dotenv import load_dotenv
from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup
from telegram.ext import (
    Application, CommandHandler, CallbackQueryHandler,
    ContextTypes, MessageHandler, filters
)

load_dotenv()

BOT_TOKEN = os.getenv("BOT_TOKEN")
ADMIN_IDS = [int(x.strip()) for x in os.getenv("ADMIN_IDS", "").split(",") if x.strip()]
DB_FILE = Path("rankings.json")

logging.basicConfig(
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    level=logging.INFO
)
logger = logging.getLogger(__name__)


# ---------- DATABASE ----------
def load_db():
    if DB_FILE.exists():
        with open(DB_FILE, "r") as f:
            return json.load(f)
    return {"groups": {}}


def save_db(db):
    with open(DB_FILE, "w") as f:
        json.dump(db, f, indent=2)


def get_group(db, chat_id):
    gid = str(chat_id)
    if gid not in db["groups"]:
        db["groups"][gid] = {"members": {}, "title": ""}
    return db["groups"][gid]


# ---------- BLOCKQUOTE FORMATTER ----------
def premium_blockquote(command: str, result: str, user_name: str = "Administrator", status: str = "SUCCESS") -> str:
    return f"""<blockquote>
╭━━━━━━━━━━━━━━━━━━━━╮
🏆 <b>KRISH GROUP RANKING PRO</b>
╰━━━━━━━━━━━━━━━━━━━━╯
❖ ᴄᴏᴍᴍᴀɴᴅ: /{command}
❖ ᴄᴀᴛᴇɢᴏʀʏ: ADVANCED RANKING SYSTEM
❖ ʀᴇsᴜʟᴛ:
{result}

❖ sᴛᴀᴛᴜs: {status}
━━━━━━━━━━━━━━━━━━━━
👤 REQUESTED BY: {user_name}
⚡ POWERED BY KRISH
</blockquote>"""


# ---------- HELPERS ----------
def is_admin(user_id):
    return user_id in ADMIN_IDS


def format_rank(rank):
    return {1: "🥇", 2: "🥈", 3: "🥉"}.get(rank, f"#{rank}")


def build_leaderboard(group):
    members = group["members"]
    if not members:
        return "No members yet!\n\nAdd members using:\n/add @username 100"
    
    sorted_members = sorted(
        members.items(),
        key=lambda x: x[1]["score"],
        reverse=True
    )
    
    text = "📊 LEADERBOARD\n━━━━━━━━━━━━━━━━━━\n\n"
    
    for idx, (uid, data) in enumerate(sorted_members, 1):
        medal = format_rank(idx)
        name = data.get("name", "Unknown")
        score = data["score"]
        text += f"{medal} {name} — {score} pts\n"
    
    text += "\n━━━━━━━━━━━━━━━━━━\n"
    total = sum(m["score"] for m in members.values())
    avg = total // len(members) if members else 0
    text += f"👥 Members: {len(members)} | 📈 Avg: {avg} | 🏅 Top: {sorted_members[0][1]['score'] if sorted_members else 0}"
    text += f"\n\nUpdated: {datetime.now().strftime('%H:%M:%S')}"
    
    return text


# ---------- COMMANDS ----------
async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    content = (
        "👑 Welcome to Krish Group Ranking Pro!\n\n"
        "The ultimate ranking system for your group.\n\n"
        "📋 Commands:\n"
        "/rank — View leaderboard\n"
        "/add @user 100 — Add member (admin)\n"
        "/remove @user — Remove member (admin)\n"
        "/boost @user 50 — Boost score (admin)\n"
        "/reset — Reset leaderboard (admin)\n"
        "/stats — Group statistics\n\n"
        "💡 Tip: Reply to any message with /add 100 to register that user."
    )
    text = premium_blockquote("start", content, update.effective_user.full_name or "User")
    await update.message.reply_text(text, parse_mode="HTML")


async def rank(update: Update, context: ContextTypes.DEFAULT_TYPE):
    db = load_db()
    group = get_group(db, update.effective_chat.id)
    raw_board = build_leaderboard(group)
    text = premium_blockquote("rank", raw_board, update.effective_user.full_name or "User")
    
    keyboard = [[
        InlineKeyboardButton("🔄 Refresh", callback_data="refresh"),
        InlineKeyboardButton("📊 Stats", callback_data="stats")
    ]]
    
    await update.message.reply_text(
        text,
        parse_mode="HTML",
        reply_markup=InlineKeyboardMarkup(keyboard)
    )


async def add_member(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_admin(update.effective_user.id):
        text = premium_blockquote("add", "⛔ Admin only!", update.effective_user.full_name or "User", "PERMISSION_DENIED")
        await update.message.reply_text(text, parse_mode="HTML")
        return
    
    db = load_db()
    chat_id = update.effective_chat.id
    group = get_group(db, chat_id)
    
    if update.message.reply_to_message:
        target = update.message.reply_to_message.from_user
        try:
            score = int(context.args[0]) if context.args else 100
        except ValueError:
            score = 100
        
        group["members"][str(target.id)] = {
            "name": target.full_name,
            "score": score,
            "username": target.username or ""
        }
        save_db(db)
        text = premium_blockquote("add", f"✅ Added {target.full_name} with {score} pts!", update.effective_user.full_name or "User")
        await update.message.reply_text(text, parse_mode="HTML")
        return
    
    if len(context.args) < 2:
        text = premium_blockquote("add", "Usage:\n/add @username 100\nOR reply to a message with /add 100", update.effective_user.full_name or "User", "ERROR")
        await update.message.reply_text(text, parse_mode="HTML")
        return
    
    username = context.args[0].lstrip("@")
    try:
        score = int(context.args[1])
    except ValueError:
        text = premium_blockquote("add", "❌ Score must be a number!", update.effective_user.full_name or "User", "ERROR")
        await update.message.reply_text(text, parse_mode="HTML")
        return
    
    group["members"][username] = {
        "name": f"@{username}",
        "score": score,
        "username": username
    }
    save_db(db)
    text = premium_blockquote("add", f"✅ Added @{username} with {score} pts!", update.effective_user.full_name or "User")
    await update.message.reply_text(text, parse_mode="HTML")


async def remove_member(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_admin(update.effective_user.id):
        text = premium_blockquote("remove", "⛔ Admin only!", update.effective_user.full_name or "User", "PERMISSION_DENIED")
        await update.message.reply_text(text, parse_mode="HTML")
        return
    
    db = load_db()
    group = get_group(db, update.effective_chat.id)
    
    if update.message.reply_to_message:
        target_id = str(update.message.reply_to_message.from_user.id)
        if target_id in group["members"]:
            name = group["members"][target_id]["name"]
            del group["members"][target_id]
            save_db(db)
            text = premium_blockquote("remove", f"🗑 Removed {name}", update.effective_user.full_name or "User")
            await update.message.reply_text(text, parse_mode="HTML")
        else:
            text = premium_blockquote("remove", "❌ User not in leaderboard.", update.effective_user.full_name or "User", "ERROR")
            await update.message.reply_text(text, parse_mode="HTML")
        return
    
    if not context.args:
        text = premium_blockquote("remove", "Usage: /remove @username or reply to user", update.effective_user.full_name or "User", "ERROR")
        await update.message.reply_text(text, parse_mode="HTML")
        return
    
    username = context.args[0].lstrip("@").lower()
    for uid, data in list(group["members"].items()):
        if data.get("username", "").lower() == username or data["name"].lower() == username.lower():
            name = data["name"]
            del group["members"][uid]
            save_db(db)
            text = premium_blockquote("remove", f"🗑 Removed {name}", update.effective_user.full_name or "User")
            await update.message.reply_text(text, parse_mode="HTML")
            return
    
    text = premium_blockquote("remove", "❌ User not found.", update.effective_user.full_name or "User", "ERROR")
    await update.message.reply_text(text, parse_mode="HTML")


async def boost(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_admin(update.effective_user.id):
        text = premium_blockquote("boost", "⛔ Admin only!", update.effective_user.full_name or "User", "PERMISSION_DENIED")
        await update.message.reply_text(text, parse_mode="HTML")
        return
    
    db = load_db()
    group = get_group(db, update.effective_chat.id)
    
    if update.message.reply_to_message:
        target_id = str(update.message.reply_to_message.from_user.id)
        if target_id not in group["members"]:
            text = premium_blockquote("boost", "❌ User not in leaderboard. Use /add first.", update.effective_user.full_name or "User", "ERROR")
            await update.message.reply_text(text, parse_mode="HTML")
            return
        try:
            amount = int(context.args[0]) if context.args else 50
        except ValueError:
            amount = 50
        
        group["members"][target_id]["score"] += amount
        save_db(db)
        name = group["members"][target_id]["name"]
        new_score = group["members"][target_id]["score"]
        text = premium_blockquote("boost", f"⚡ {name} boosted by +{amount}!\n💰 New score: {new_score}", update.effective_user.full_name or "User")
        await update.message.reply_text(text, parse_mode="HTML")
        return
    
    if len(context.args) < 2:
        text = premium_blockquote("boost", "Usage: /boost @user 50 or reply + /boost 50", update.effective_user.full_name or "User", "ERROR")
        await update.message.reply_text(text, parse_mode="HTML")
        return
    
    username = context.args[0].lstrip("@").lower()
    try:
        amount = int(context.args[1])
    except ValueError:
        text = premium_blockquote("boost", "❌ Amount must be a number!", update.effective_user.full_name or "User", "ERROR")
        await update.message.reply_text(text, parse_mode="HTML")
        return
    
    for uid, data in group["members"].items():
        if data.get("username", "").lower() == username or data["name"].lower() == username.lower():
            data["score"] += amount
            save_db(db)
            text = premium_blockquote("boost", f"⚡ {data['name']} boosted by +{amount}!\n💰 New score: {data['score']}", update.effective_user.full_name or "User")
            await update.message.reply_text(text, parse_mode="HTML")
            return
    
    text = premium_blockquote("boost", "❌ User not found.", update.effective_user.full_name or "User", "ERROR")
    await update.message.reply_text(text, parse_mode="HTML")


async def reset_rank(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_admin(update.effective_user.id):
        text = premium_blockquote("reset", "⛔ Admin only!", update.effective_user.full_name or "User", "PERMISSION_DENIED")
        await update.message.reply_text(text, parse_mode="HTML")
        return
    
    db = load_db()
    group = get_group(db, update.effective_chat.id)
    group["members"] = {}
    save_db(db)
    text = premium_blockquote("reset", "🔄 Leaderboard reset! All members removed.", update.effective_user.full_name or "User")
    await update.message.reply_text(text, parse_mode="HTML")


async def stats(update: Update, context: ContextTypes.DEFAULT_TYPE):
    db = load_db()
    group = get_group(db, update.effective_chat.id)
    members = group["members"]
    
    if not members:
        text = premium_blockquote("stats", "📊 No members yet. Use /add to start!", update.effective_user.full_name or "User")
        await update.message.reply_text(text, parse_mode="HTML")
        return
    
    scores = [m["score"] for m in members.values()]
    top = max(members.items(), key=lambda x: x[1]["score"])
    
    content = (
        "📊 GROUP STATISTICS\n"
        "━━━━━━━━━━━━━━━━━━\n"
        f"👥 Total members: {len(members)}\n"
        f"📈 Average score: {sum(scores) // len(scores)}\n"
        f"🏅 Highest score: {top[1]['score']} ({top[1]['name']})\n"
        f"📉 Lowest score: {min(scores)}\n"
        f"➕ Total points: {sum(scores)}"
    )
    text = premium_blockquote("stats", content, update.effective_user.full_name or "User")
    await update.message.reply_text(text, parse_mode="HTML")


# ---------- CALLBACKS ----------
async def button_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    
    db = load_db()
    group = get_group(db, query.message.chat_id)
    
    if query.data == "refresh":
        raw_board = build_leaderboard(group)
        text = premium_blockquote("rank", raw_board, query.from_user.full_name or "User")
        keyboard = [[
            InlineKeyboardButton("🔄 Refresh", callback_data="refresh"),
            InlineKeyboardButton("📊 Stats", callback_data="stats")
        ]]
        try:
            await query.edit_message_text(
                text, parse_mode="HTML",
                reply_markup=InlineKeyboardMarkup(keyboard)
            )
        except Exception:
            pass
    
    elif query.data == "stats":
        members = group["members"]
        if not members:
            await query.answer("No members yet!", show_alert=True)
            return
        scores = [m["score"] for m in members.values()]
        await query.answer(
            f"👥 {len(members)} members | Avg: {sum(scores)//len(scores)} | Top: {max(scores)}",
            show_alert=True
        )


# ---------- MAIN ----------
def main():
    if not BOT_TOKEN:
        print("❌ ERROR: BOT_TOKEN not set in .env file!")
        return
    
    app = Application.builder().token(BOT_TOKEN).build()
    
    app.add_handler(CommandHandler("start", start))
    app.add_handler(CommandHandler("help", start))
    app.add_handler(CommandHandler("rank", rank))
    app.add_handler(CommandHandler("leaderboard", rank))
    app.add_handler(CommandHandler("add", add_member))
    app.add_handler(CommandHandler("remove", remove_member))
    app.add_handler(CommandHandler("boost", boost))
    app.add_handler(CommandHandler("reset", reset_rank))
    app.add_handler(CommandHandler("stats", stats))
    app.add_handler(CallbackQueryHandler(button_handler))
    
    print("🤖 Krish Group Ranking Pro Bot is running with Premium Krish Blockquote styling...")
    app.run_polling(allowed_updates=Update.ALL_TYPES)


if __name__ == "__main__":
    main()

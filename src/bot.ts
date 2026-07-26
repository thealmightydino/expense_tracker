import TelegramBot from 'node-telegram-bot-api';
import Anthropic from '@anthropic-ai/sdk';
import { Octokit } from '@octokit/rest';
import dotenv from 'dotenv';

dotenv.config();

const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
const anthropicKey = process.env.ANTHROPIC_API_KEY;
const githubToken = process.env.GITHUB_TOKEN;

if (!telegramToken) throw new Error('TELEGRAM_BOT_TOKEN is missing from .env');
if (!anthropicKey) throw new Error('ANTHROPIC_API_KEY is missing from .env');
if (!githubToken) throw new Error('GITHUB_TOKEN is missing from .env');

const bot = new TelegramBot(telegramToken, { polling: true });
const anthropic = new Anthropic({ apiKey: anthropicKey });
const octokit = new Octokit({ auth: githubToken });

// Update these to match your actual GitHub username and repo name
const REPO_OWNER = 'thealmightydino';
const REPO_NAME = 'expense_tracker';
const DATA_PATH = 'data.json';

console.log('Bot is running... send it a message on Telegram!');

async function parseExpense(message: string) {
  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-5',
    max_tokens: 300,
    messages: [
      {
        role: 'user',
        content: `Parse this expense message into JSON with keys: amount (number), currency (string, default "USD" if not specified), category (string, pick from: Food, Transport, Groceries, Entertainment, Shopping, Bills, Health, Other), merchant (string or null), date (string, YYYY-MM-DD, use today if not mentioned — today is ${new Date().toISOString().split('T')[0]}).

Message: "${message}"

Respond with ONLY the JSON object, no other text, no markdown formatting.`,
      },
    ],
  });

  const textBlock = response.content.find((block) => block.type === 'text');
  if (!textBlock || textBlock.type !== 'text') {
    throw new Error('No text response from Claude');
  }

  return JSON.parse(textBlock.text);
}

async function saveExpenseToGithub(expense: any) {
  // 1. Try to get the current file (so we can append to it)
  let currentExpenses: any[] = [];
  let sha: string | undefined;

  try {
    const { data } = await octokit.repos.getContent({
      owner: REPO_OWNER,
      repo: REPO_NAME,
      path: DATA_PATH,
    });

    if ('content' in data) {
      const decoded = Buffer.from(data.content, 'base64').toString('utf-8');
      currentExpenses = JSON.parse(decoded);
      sha = data.sha;
    }
  } catch (err: any) {
    if (err.status !== 404) throw err; // 404 just means file doesn't exist yet — that's fine
  }

  // 2. Append the new expense
  currentExpenses.push({ ...expense, loggedAt: new Date().toISOString() });

  // 3. Commit the updated file back to GitHub
  const updatedContent = Buffer.from(JSON.stringify(currentExpenses, null, 2)).toString('base64');

  await octokit.repos.createOrUpdateFileContents({
    owner: REPO_OWNER,
    repo: REPO_NAME,
    path: DATA_PATH,
    message: `Add expense: ${expense.amount} ${expense.category}`,
    content: updatedContent,
    sha, // omit-equivalent: undefined if file didn't exist yet, which creates it fresh
  });
}

bot.on('message', async (msg) => {
  const chatId = msg.chat.id;
  const text = msg.text;

  if (!text) return;

  console.log(`Received: ${text}`);

  try {
    const expense = await parseExpense(text);
    console.log('Parsed:', expense);

    await saveExpenseToGithub(expense);
    console.log('Saved to GitHub');

    bot.sendMessage(
      chatId,
      `Logged: $${expense.amount} on ${expense.category}${expense.merchant ? ` at ${expense.merchant}` : ''} (${expense.date})`
    );
  } catch (err) {
    console.error('Error processing expense:', err);
    bot.sendMessage(chatId, "Sorry, I couldn't process that. Try something like 'coffee 5.50'.");
  }
});
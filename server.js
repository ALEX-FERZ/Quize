import express from 'express';
import QRCode from 'qrcode';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { blocks, BLOCK_SECONDS } from './src/questions.js';
import { QuizStore } from './src/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const store = new QuizStore(process.env.DATABASE_PATH);
const port = Number(process.env.PORT || 3000);

app.set('trust proxy', true);
app.use(express.json({ limit: '32kb' }));

function broadcastLeaderboard() {
  const message = JSON.stringify({ type: 'leaderboard', items: store.getLeaderboard() });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(message);
  }
}

function normalizeAnswers(blockIndex, input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const answers = {};
  for (const question of blocks[blockIndex].questions) {
    const answer = source[question.id];
    if (Number.isInteger(answer) && answer >= 0 && answer <= 3) {
      answers[question.id] = answer;
    }
  }
  return answers;
}

function countCorrect(blockIndex, answers) {
  return blocks[blockIndex].questions.reduce(
    (total, question) => total + (answers[question.id] === question.correct ? 1 : 0),
    0
  );
}

function finishBlock(participantId, blockIndex, status, suppliedAnswers, shouldBroadcast = true) {
  const block = store.getBlock(participantId, blockIndex);
  if (!block || block.status !== 'active') return false;

  let savedAnswers = {};
  try {
    savedAnswers = JSON.parse(block.answers);
  } catch {
    savedAnswers = {};
  }

  const answers = normalizeAnswers(blockIndex, suppliedAnswers ?? savedAnswers);
  const correctCount = countCorrect(blockIndex, answers);
  const completed = store.completeBlock({
    participantId,
    blockIndex,
    status,
    answers,
    correctCount,
    savedAt: Date.now(),
    finalBlock: blockIndex === blocks.length - 1
  });

  if (completed && shouldBroadcast) broadcastLeaderboard();
  return completed;
}

function publicBlock(block) {
  return {
    index: block.block_index,
    number: block.block_index + 1,
    id: blocks[block.block_index].id,
    title: blocks[block.block_index].title,
    deadline: block.deadline,
    startedAt: block.started_at,
    answers: JSON.parse(block.answers),
    questions: blocks[block.block_index].questions.map(({ correct, ...question }) => question)
  };
}

function getSessionState(participant) {
  let participantBlocks = store.getBlocks(participant.id);
  if (participantBlocks.length === 0) {
    const now = Date.now();
    store.startBlock(participant.id, 0, now, now + BLOCK_SECONDS * 1000);
    participantBlocks = store.getBlocks(participant.id);
  }

  let current = participantBlocks.at(-1);
  if (current.status === 'active' && current.deadline <= Date.now()) {
    finishBlock(participant.id, current.block_index, 'expired');
    current = store.getBlock(participant.id, current.block_index);
  }

  const freshParticipant = store.getParticipant(participant.id);
  const base = {
    participant: {
      firstName: freshParticipant.first_name,
      lastName: freshParticipant.last_name,
      groupName: freshParticipant.group_name,
      score: freshParticipant.score
    },
    totalBlocks: blocks.length,
    blockSeconds: BLOCK_SECONDS,
    serverNow: Date.now()
  };

  if (current.status === 'active') {
    return { ...base, stage: 'active', block: publicBlock(current) };
  }

  if (current.block_index === blocks.length - 1) {
    return { ...base, stage: 'finished' };
  }

  return {
    ...base,
    stage: 'between',
    completedBlock: current.block_index + 1,
    expired: current.status === 'expired',
    nextBlock: current.block_index + 2
  };
}

function authenticate(req, res, next) {
  const authorization = req.get('authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  const participant = token ? store.getParticipantByToken(token) : null;
  if (!participant) return res.status(401).json({ error: 'Сессия не найдена. Войдите в квиз заново.' });
  req.participant = participant;
  next();
}

function requiredText(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').slice(0, maxLength);
}

app.get('/api/health', (req, res) => {
  res.json({ ok: true, participants: store.getLeaderboard().length });
});

app.get('/api/leaderboard', (req, res) => {
  res.json({ items: store.getLeaderboard(), serverNow: Date.now() });
});

app.get('/api/quiz-link', async (req, res, next) => {
  try {
    const origin = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    const quizUrl = `${origin}/quiz`;
    const qrDataUrl = await QRCode.toDataURL(quizUrl, {
      width: 640,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#102a43', light: '#ffffff' }
    });
    res.json({ quizUrl, qrDataUrl });
  } catch (error) {
    next(error);
  }
});

app.post('/api/join', (req, res) => {
  const firstName = requiredText(req.body.firstName, 60);
  const lastName = requiredText(req.body.lastName, 60);
  const groupName = requiredText(req.body.groupName, 40);
  if (!firstName || !lastName || !groupName) {
    return res.status(400).json({ error: 'Заполните фамилию, имя и группу.' });
  }

  const participant = {
    id: randomUUID(),
    token: randomBytes(32).toString('base64url'),
    firstName,
    lastName,
    groupName,
    now: Date.now()
  };
  store.createParticipant(participant);
  broadcastLeaderboard();
  res.status(201).json({ token: participant.token, state: getSessionState(participant) });
});

app.get('/api/session', authenticate, (req, res) => {
  res.json(getSessionState(req.participant));
});

app.put('/api/block/:index/draft', authenticate, (req, res) => {
  const blockIndex = Number(req.params.index);
  const block = store.getBlock(req.participant.id, blockIndex);
  if (!Number.isInteger(blockIndex) || !blocks[blockIndex] || !block || block.status !== 'active') {
    return res.status(409).json({ error: 'Этот блок уже закрыт.' });
  }
  if (block.deadline <= Date.now()) {
    finishBlock(req.participant.id, blockIndex, 'expired');
    return res.status(409).json({ error: 'Время блока истекло.', state: getSessionState(req.participant) });
  }

  store.saveDraft(req.participant.id, blockIndex, normalizeAnswers(blockIndex, req.body.answers));
  res.json({ ok: true, serverNow: Date.now() });
});

app.post('/api/block/:index/submit', authenticate, (req, res) => {
  const blockIndex = Number(req.params.index);
  const block = store.getBlock(req.participant.id, blockIndex);
  if (!Number.isInteger(blockIndex) || !blocks[blockIndex] || !block) {
    return res.status(404).json({ error: 'Блок не найден.' });
  }
  if (block.status !== 'active') return res.json({ state: getSessionState(req.participant) });

  const answers = normalizeAnswers(blockIndex, req.body.answers);
  if (block.deadline <= Date.now()) {
    finishBlock(req.participant.id, blockIndex, 'expired', answers);
    return res.json({ state: getSessionState(req.participant) });
  }
  if (Object.keys(answers).length !== 3) {
    return res.status(400).json({ error: 'Выберите ответ на каждый из трёх вопросов.' });
  }

  finishBlock(req.participant.id, blockIndex, 'saved', answers);
  res.json({ state: getSessionState(req.participant) });
});

app.post('/api/next', authenticate, (req, res) => {
  let current = store.getBlocks(req.participant.id).at(-1);
  if (!current) return res.json({ state: getSessionState(req.participant) });

  if (current.status === 'active') {
    if (current.deadline > Date.now()) {
      return res.status(409).json({ error: 'Сначала сохраните ответы или дождитесь окончания времени.' });
    }
    finishBlock(req.participant.id, current.block_index, 'expired');
    current = store.getBlock(req.participant.id, current.block_index);
  }

  const nextIndex = current.block_index + 1;
  if (nextIndex >= blocks.length) return res.json({ state: getSessionState(req.participant) });
  if (!store.getBlock(req.participant.id, nextIndex)) {
    const now = Date.now();
    store.startBlock(req.participant.id, nextIndex, now, now + BLOCK_SECONDS * 1000);
  }
  res.json({ state: getSessionState(req.participant) });
});

app.get('/quiz', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'quiz.html'));
});

app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Метод не найден.' });
});

app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: 'Внутренняя ошибка сервера.' });
});

wss.on('connection', (socket) => {
  socket.send(JSON.stringify({ type: 'leaderboard', items: store.getLeaderboard() }));
  socket.isAlive = true;
  socket.on('pong', () => { socket.isAlive = true; });
});

const expirationTimer = setInterval(() => {
  const expired = store.getExpiredBlocks(Date.now());
  let changed = false;
  for (const block of expired) {
    changed = finishBlock(block.participant_id, block.block_index, 'expired', undefined, false) || changed;
  }
  if (changed) broadcastLeaderboard();
}, 500);

const heartbeatTimer = setInterval(() => {
  for (const socket of wss.clients) {
    if (socket.isAlive === false) {
      socket.terminate();
      continue;
    }
    socket.isAlive = false;
    socket.ping();
  }
}, 30000);

server.listen(port, '0.0.0.0', () => {
  console.log(`Квиз запущен: http://localhost:${port}`);
});

function shutdown() {
  clearInterval(expirationTimer);
  clearInterval(heartbeatTimer);
  wss.close();
  server.close(() => {
    store.close();
    process.exit(0);
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

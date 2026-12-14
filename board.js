const panel = document.querySelector('#board-panel');
const qrButton = document.querySelector('#qr-button');
const ratingButton = document.querySelector('#rating-button');
const connectionDot = document.querySelector('#connection-dot');
const connectionText = document.querySelector('#connection-text');
let leaderboard = [];
let mode = 'welcome';
let socket;
let qrRequest;

function correctAnswersLabel(score) {
  const lastTwo = score % 100;
  const last = score % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return `${score} правильных ответов`;
  if (last === 1) return `${score} правильный ответ`;
  if (last >= 2 && last <= 4) return `${score} правильных ответа`;
  return `${score} правильных ответов`;
}

function setMode(nextMode) {
  mode = nextMode;
  qrButton.classList.toggle('active', mode === 'qr');
  ratingButton.classList.toggle('active', mode === 'rating');
  if (mode === 'rating') renderLeaderboard();
}

function renderLeaderboard() {
  panel.replaceChildren();
  const wrapper = document.createElement('div');
  wrapper.className = 'rating-screen';
  const heading = document.createElement('div');
  heading.className = 'rating-heading';
  const title = document.createElement('h2');
  title.textContent = 'Таблица лидеров';
  const subtitle = document.createElement('p');
  subtitle.textContent = 'Результаты обновляются автоматически';
  heading.append(title, subtitle);

  const grid = document.createElement('div');
  grid.className = 'leaderboard-grid';
  for (let index = 0; index < 5; index += 1) {
    const person = leaderboard[index];
    const card = document.createElement('article');
    card.className = `leader-card rank-${index + 1}`;
    if (!person) card.classList.add('empty');

    const rank = document.createElement('div');
    rank.className = 'rank-number';
    rank.textContent = index + 1;
    const avatar = document.createElement('div');
    avatar.className = 'leader-avatar';
    avatar.textContent = person ? `${person.lastName[0] || ''}${person.firstName[0] || ''}`.toUpperCase() : '—';
    const name = document.createElement('h3');
    name.textContent = person ? `${person.lastName} ${person.firstName}` : 'Ожидаем участника';
    const group = document.createElement('p');
    group.className = 'leader-group';
    group.textContent = person ? `Группа ${person.groupName}` : 'Место свободно';
    const score = document.createElement('div');
    score.className = 'leader-score';
    score.textContent = person ? correctAnswersLabel(person.score) : '0 правильных ответов';
    card.append(rank, avatar, name, group, score);
    grid.append(card);
  }
  wrapper.append(heading, grid);
  panel.append(wrapper);
}

async function showQr() {
  setMode('qr');
  panel.innerHTML = '<div class="loading-screen"><div class="spinner"></div><p>Создаём QR-код…</p></div>';
  try {
    qrRequest = fetch('/api/quiz-link');
    const response = await qrRequest;
    if (!response.ok) throw new Error('Не удалось получить QR-код');
    const data = await response.json();
    if (mode !== 'qr') return;
    panel.replaceChildren();
    const wrapper = document.createElement('div');
    wrapper.className = 'qr-screen';
    const text = document.createElement('div');
    text.className = 'qr-copy';
    const eyebrow = document.createElement('p');
    eyebrow.className = 'eyebrow';
    eyebrow.textContent = 'Присоединяйтесь к игре';
    const title = document.createElement('h2');
    title.textContent = 'Отсканируйте QR-код';
    const description = document.createElement('p');
    description.textContent = 'Наведите камеру телефона, укажите фамилию, имя и группу. Таймер запустится после нажатия «Начать квиз».';
    const link = document.createElement('a');
    link.href = data.quizUrl;
    link.textContent = data.quizUrl;
    link.target = '_blank';
    link.rel = 'noopener';
    text.append(eyebrow, title, description, link);
    const image = document.createElement('img');
    image.className = 'qr-image';
    image.src = data.qrDataUrl;
    image.alt = `QR-код для входа в квиз: ${data.quizUrl}`;
    wrapper.append(text, image);
    panel.append(wrapper);
  } catch (error) {
    panel.innerHTML = '<div class="welcome-screen"><h2>QR-код недоступен</h2><p>Проверьте подключение и попробуйте ещё раз.</p></div>';
  }
}

async function loadLeaderboard() {
  try {
    const response = await fetch('/api/leaderboard');
    if (!response.ok) return;
    leaderboard = (await response.json()).items;
    if (mode === 'rating') renderLeaderboard();
  } catch {
    // WebSocket продолжит попытки подключения.
  }
}

function connect() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(`${protocol}//${location.host}/ws`);
  socket.addEventListener('open', () => {
    connectionDot.classList.add('online');
    connectionText.textContent = 'Онлайн';
  });
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.type === 'leaderboard') {
      leaderboard = message.items;
      if (mode === 'rating') renderLeaderboard();
    }
  });
  socket.addEventListener('close', () => {
    connectionDot.classList.remove('online');
    connectionText.textContent = 'Переподключение…';
    setTimeout(connect, 2000);
  });
  socket.addEventListener('error', () => socket.close());
}

qrButton.addEventListener('click', showQr);
ratingButton.addEventListener('click', () => setMode('rating'));
loadLeaderboard();
setInterval(loadLeaderboard, 5000);
connect();

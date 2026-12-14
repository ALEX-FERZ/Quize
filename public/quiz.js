const views = {
  join: document.querySelector('#join-view'),
  game: document.querySelector('#game-view'),
  between: document.querySelector('#between-view'),
  finished: document.querySelector('#finished-view'),
  loading: document.querySelector('#loading-view')
};
const joinForm = document.querySelector('#join-form');
const joinError = document.querySelector('#join-error');
const answersForm = document.querySelector('#answers-form');
const questionsContainer = document.querySelector('#questions');
const saveButton = document.querySelector('#save-button');
const gameError = document.querySelector('#game-error');
const timerElement = document.querySelector('#timer');
const nextButton = document.querySelector('#next-button');
const storageKey = 'economicQuizToken';
let token = localStorage.getItem(storageKey);
let state;
let answers = {};
let timerInterval;
let draftTimer;
let clockOffset = 0;
let expirationHandled = false;

function showView(name) {
  for (const [viewName, element] of Object.entries(views)) element.hidden = viewName !== name;
  window.scrollTo({ top: 0, behavior: 'instant' });
}

async function api(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(url, { ...options, headers });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || 'Ошибка соединения');
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function updateTimer() {
  if (!state || state.stage !== 'active') return;
  const remaining = Math.max(0, state.block.deadline - (Date.now() + clockOffset));
  const seconds = Math.ceil(remaining / 1000);
  const minutesText = String(Math.floor(seconds / 60)).padStart(2, '0');
  const secondsText = String(seconds % 60).padStart(2, '0');
  timerElement.textContent = `${minutesText}:${secondsText}`;
  timerElement.classList.toggle('urgent', seconds <= 15);

  if (remaining <= 0 && !expirationHandled) {
    expirationHandled = true;
    clearInterval(timerInterval);
    for (const input of answersForm.querySelectorAll('input')) input.disabled = true;
    saveButton.disabled = true;
    saveButton.textContent = 'Время вышло. Сохраняем ответы…';
    submitAnswers(true);
  }
}

function selectAnswer(questionId, answerIndex) {
  if (expirationHandled) return;
  answers[questionId] = answerIndex;
  for (const label of questionsContainer.querySelectorAll(`label[data-question="${questionId}"]`)) {
    label.classList.toggle('selected', Number(label.dataset.answer) === answerIndex);
  }
  saveButton.disabled = Object.keys(answers).length !== 3;
  gameError.textContent = '';
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, 150);
}

function renderQuestions() {
  questionsContainer.replaceChildren();
  state.block.questions.forEach((question, questionIndex) => {
    const card = document.createElement('fieldset');
    card.className = 'question-card';
    const legend = document.createElement('legend');
    legend.textContent = `${questionIndex + 1}. ${question.text}`;
    card.append(legend);
    const options = document.createElement('div');
    options.className = 'answer-options';

    question.options.forEach((option, answerIndex) => {
      const label = document.createElement('label');
      label.dataset.question = question.id;
      label.dataset.answer = answerIndex;
      label.className = 'answer-option';
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = question.id;
      input.value = answerIndex;
      input.checked = answers[question.id] === answerIndex;
      const letter = document.createElement('span');
      letter.className = 'answer-letter';
      letter.textContent = ['а', 'б', 'в', 'г'][answerIndex];
      const text = document.createElement('span');
      text.textContent = option;
      label.classList.toggle('selected', input.checked);
      label.append(input, letter, text);
      label.addEventListener('click', (event) => {
        event.preventDefault();
        input.checked = true;
        selectAnswer(question.id, answerIndex);
      });
      options.append(label);
    });
    card.append(options);
    questionsContainer.append(card);
  });
  saveButton.disabled = Object.keys(answers).length !== 3;
}

function renderState(nextState) {
  state = nextState;
  clearInterval(timerInterval);
  clearTimeout(draftTimer);
  expirationHandled = false;
  clockOffset = state.serverNow - Date.now();
  gameError.textContent = '';
  saveButton.textContent = 'Сохранить ответы и завершить блок';

  if (state.stage === 'active') {
    answers = { ...state.block.answers };
    document.querySelector('#participant-name').textContent = `${state.participant.lastName} ${state.participant.firstName}`;
    document.querySelector('#block-progress').textContent = `Блок ${state.block.number} из ${state.totalBlocks}`;
    document.querySelector('#progress-bar').style.width = `${(state.block.number / state.totalBlocks) * 100}%`;
    document.querySelector('#block-title').textContent = `${state.block.id}. ${state.block.title}`;
    renderQuestions();
    showView('game');
    updateTimer();
    timerInterval = setInterval(updateTimer, 200);
    return;
  }

  if (state.stage === 'between') {
    document.querySelector('#between-text').textContent = state.expired
      ? `Время блока ${state.completedBlock} истекло. Выбранные ответы зафиксированы. Далее — блок ${state.nextBlock}.`
      : `Блок ${state.completedBlock} завершён. Когда будете готовы, откройте блок ${state.nextBlock}.`;
    nextButton.disabled = false;
    showView('between');
    return;
  }

  document.querySelector('#final-result').textContent = `Ваш результат: ${state.participant.score} из 36 правильных ответов`;
  showView('finished');
}

async function saveDraft() {
  if (!state || state.stage !== 'active' || expirationHandled) return;
  try {
    await api(`/api/block/${state.block.index}/draft`, {
      method: 'PUT',
      body: JSON.stringify({ answers })
    });
  } catch (error) {
    if (error.data?.state) renderState(error.data.state);
  }
}

async function submitAnswers(expired = false) {
  if (!state || state.stage !== 'active') return;
  if (!expired && Object.keys(answers).length !== 3) {
    gameError.textContent = 'Выберите ответ на каждый из трёх вопросов.';
    return;
  }
  saveButton.disabled = true;
  saveButton.textContent = 'Сохраняем…';
  try {
    const data = await api(`/api/block/${state.block.index}/submit`, {
      method: 'POST',
      body: JSON.stringify({ answers })
    });
    renderState(data.state);
  } catch (error) {
    if (error.data?.state) return renderState(error.data.state);
    gameError.textContent = 'Не удалось сохранить ответы. Проверьте интернет и нажмите ещё раз.';
    saveButton.disabled = Object.keys(answers).length !== 3;
    saveButton.textContent = 'Повторить сохранение';
  }
}

async function loadSession() {
  showView('loading');
  try {
    const data = await api('/api/session');
    renderState(data);
  } catch (error) {
    if (error.status === 401) {
      localStorage.removeItem(storageKey);
      token = null;
      joinError.textContent = 'Прежняя сессия недоступна. Войдите заново.';
      showView('join');
    } else {
      joinError.textContent = 'Сервер недоступен. Проверьте подключение и обновите страницу.';
      showView('join');
    }
  }
}

joinForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  joinError.textContent = '';
  const button = joinForm.querySelector('button');
  button.disabled = true;
  button.textContent = 'Входим…';
  const formData = new FormData(joinForm);
  try {
    const data = await api('/api/join', {
      method: 'POST',
      body: JSON.stringify({
        lastName: formData.get('lastName'),
        firstName: formData.get('firstName'),
        groupName: formData.get('groupName')
      })
    });
    token = data.token;
    localStorage.setItem(storageKey, token);
    renderState(data.state);
  } catch (error) {
    joinError.textContent = error.message || 'Не удалось войти. Попробуйте ещё раз.';
  } finally {
    button.disabled = false;
    button.textContent = 'Начать квиз';
  }
});

answersForm.addEventListener('submit', (event) => {
  event.preventDefault();
  submitAnswers();
});

nextButton.addEventListener('click', async () => {
  nextButton.disabled = true;
  nextButton.textContent = 'Открываем блок…';
  try {
    const data = await api('/api/next', { method: 'POST' });
    renderState(data.state);
  } catch (error) {
    nextButton.disabled = false;
    document.querySelector('#between-text').textContent = error.message;
  } finally {
    nextButton.textContent = 'Перейти к следующему блоку';
  }
});

if (token) loadSession();
else showView('join');

(() => {
  'use strict';
  const ENDPOINT = 'https://dbndcyncbzyfqajofagb.supabase.co/functions/v1/britney-welcome/status';
  const params = new URLSearchParams(location.search);
  const paymentId = params.get('PaymentId') || params.get('paymentId') || '';
  const orderId = params.get('OrderId') || params.get('orderId') || '';
  const title = document.getElementById('status-title');
  const message = document.getElementById('status-message');
  const retry = document.getElementById('retry');
  const pending = document.getElementById('pending');
  const confirmed = document.getElementById('confirmed');
  const valid = /^[0-9]{1,30}$/.test(paymentId) && /^[A-Za-z0-9._-]{1,128}$/.test(orderId);
  let running = false;
  let timer;
  let attempts = 0;

  function waiting() {
    title.textContent = 'Ожидаем подтверждение';
    message.textContent = 'Подтверждение от банка пока не получено. Проверьте ещё раз чуть позже. Если нужна помощь, напишите нам.';
    retry.disabled = false;
    retry.hidden = false;
    running = false;
  }

  async function check() {
    if (!running) return;
    attempts += 1;
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({ paymentId, orderId }),
        signal: controller.signal,
      });
      if (!response.ok) {
        waiting();
        return;
      }
      const state = await response.json();
      if (state.payment === 'confirmed') {
        running = false;
        pending.hidden = true;
        confirmed.hidden = false;
        document.title = 'Поздравляем! — BRITNEY';
        confirmed.focus({ preventScroll: true });
        return;
      }
      if (state.payment !== 'pending' || attempts >= 12) {
        waiting();
        return;
      }
      timer = setTimeout(check, 2500);
    } catch {
      waiting();
    } finally {
      clearTimeout(deadline);
    }
  }

  function start() {
    if (!valid || running) return;
    clearTimeout(timer);
    attempts = 0;
    running = true;
    retry.hidden = true;
    retry.disabled = true;
    title.textContent = 'Проверяем оплату';
    message.textContent = 'Ожидаем подтверждение от банка. Обычно это занимает несколько секунд.';
    void check();
  }

  retry.addEventListener('click', start);
  addEventListener('pagehide', () => { running = false; clearTimeout(timer); });
  if (params.get('result') === 'failed') {
    title.textContent = 'Оплата не завершена';
    message.textContent = 'Банк не подтвердил успешную оплату. Если деньги списались, напишите нам — поможем разобраться.';
  } else if (!valid) {
    title.textContent = 'Подтверждение оплаты';
    message.textContent = 'Эта страница открывается после оплаты на сайте банка. Если вы уже оплатили обучение и нужна помощь, напишите нам.';
  } else {
    start();
  }
})();

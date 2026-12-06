(function () {
  'use strict';

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-toggle-menu]');
    if (t) document.body.classList.toggle('menu-open');
    var back = e.target.closest('[data-back]');
    if (back && history.length > 1) { e.preventDefault(); history.back(); }
  });

  document.addEventListener('submit', function (e) {
    var f = e.target;
    var msg = f.getAttribute('data-confirm');
    if (msg && !window.confirm(msg)) e.preventDefault();
  });

  // Word counter for GDB answers.
  document.querySelectorAll('[data-wordcount]').forEach(function (ta) {
    var out = ta.parentNode.querySelector('[data-wordcount-out]');
    function upd() { var n = (ta.value.trim().match(/\S+/g) || []).length; if (out) out.textContent = n + ' words'; }
    ta.addEventListener('input', upd); upd();
  });

  // Timed quiz: countdown, autosave and auto-submit.
  var form = document.getElementById('quiz-form');
  var timer = document.getElementById('timer');
  if (form && timer) {
    var end = Date.now() + parseInt(timer.getAttribute('data-remaining'), 10) * 1000;
    var submitting = false;
    var state = document.getElementById('save-state');

    function submit() {
      if (submitting) return;
      submitting = true;
      window.removeEventListener('beforeunload', warn);
      HTMLFormElement.prototype.submit.call(form);
    }
    function tick() {
      var left = Math.max(0, Math.round((end - Date.now()) / 1000));
      var m = Math.floor(left / 60), s = left % 60;
      timer.textContent = m + ':' + (s < 10 ? '0' : '') + s;
      timer.classList.toggle('timer-low', left <= 60);
      if (left <= 0) { if (state) state.textContent = 'Time is up. Submitting…'; submit(); } else setTimeout(tick, 500);
    }
    tick();

    function save() {
      var body = new URLSearchParams(new FormData(form));
      fetch(form.getAttribute('data-save'), { method: 'POST', body: body, credentials: 'same-origin' })
        .then(function (r) { if (state) state.textContent = r.ok ? 'Saved at ' + new Date().toLocaleTimeString() : 'Could not save. Check your connection.'; })
        .catch(function () { if (state) state.textContent = 'Could not save. Check your connection.'; });
    }
    form.addEventListener('change', save);

    function warn(e) { e.preventDefault(); e.returnValue = ''; }
    window.addEventListener('beforeunload', warn);

    var btn = form.querySelector('[data-confirm-submit]');
    if (btn) btn.addEventListener('click', function (e) {
      e.preventDefault();
      var qs = form.querySelectorAll('fieldset.question');
      var unanswered = 0;
      qs.forEach(function (q) { if (!q.querySelector('input:checked')) unanswered++; });
      var msg = unanswered ? 'You have ' + unanswered + ' unanswered question(s). Submit anyway?' : 'Submit the quiz now?';
      if (window.confirm(msg)) submit();
    });
  }
})();

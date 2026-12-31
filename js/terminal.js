/* purrguy.me — bottom command bar */
(function () {
  'use strict';

  var dock = document.getElementById('pt-dock');
  if (!dock) return;

  var MAIL_COMMAND = 'kestrel-harbor-9341';
  var EMAIL_RE = /^[^\s@<>()"',;:]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

  var bar = document.getElementById('pt-bar');
  var input = document.getElementById('pt-input');
  var panel = document.getElementById('pt-panel');
  var output = document.getElementById('pt-output');
  var compose = document.getElementById('pt-compose');
  var toEl = document.getElementById('pt-to');
  var subjectEl = document.getElementById('pt-subject');
  var bodyEl = document.getElementById('pt-body');
  var codeRow = document.getElementById('pt-code-row');
  var codeEl = document.getElementById('pt-code');
  var sendBtn = document.getElementById('pt-send-btn');
  var cancelBtn = document.getElementById('pt-cancel-btn');
  var hintEl = document.getElementById('pt-hint');

  if (!bar || !input || !panel || !output || !compose) return;

  document.body.classList.add('pt-docked');

  /* ---- project index, read from the page cards ---- */
  var projects = [];
  Array.prototype.forEach.call(document.querySelectorAll('.projects-grid .project'), function (card) {
    var h3 = card.querySelector('h3');
    if (!h3) return;
    var name = h3.textContent.trim();
    var info = card.querySelector('.info-link');
    var bodyLink = card.querySelector('a.project-body');
    projects.push({
      name: name,
      slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''),
      link: bodyLink ? bodyLink.getAttribute('href') : (info ? info.getAttribute('href') : ''),
      info: info ? info.getAttribute('href') : ''
    });
  });

  var historyList = [];
  var historyIdx = 0;
  var composeStep = 1;
  var sending = false;

  function print(text, cls) {
    panel.hidden = false;
    var line = document.createElement('div');
    line.className = 'pt-line' + (cls ? ' ' + cls : '');
    line.textContent = text;
    output.appendChild(line);
    while (output.children.length > 80) output.removeChild(output.firstChild);
    panel.scrollTop = panel.scrollHeight;
  }

  function clearOutput() {
    output.textContent = '';
    panel.hidden = true;
  }

  function showHelp() {
    print('commands:', 'pt-ok');
    print('  help               show this help');
    print('  projects           list projects');
    print('  open <project>     open a project');
    print('  info <project>     open a project\u2019s info page');
    print('  about              what is this place');
    print('  clear              clear the terminal');
    print('press / to focus the bar, esc to close.', 'pt-dim');
  }

  function listProjects() {
    print('projects:', 'pt-ok');
    for (var i = 0; i < projects.length; i++) {
      var n = String(i + 1);
      if (n.length < 2) n = '0' + n;
      print('  ' + n + '  ' + projects[i].name);
    }
    print('use open <project> or info <project>.', 'pt-dim');
  }

  function openProject(query, which) {
    if (!query) {
      print('usage: ' + which + ' <project>', 'pt-dim');
      return;
    }
    var needle = query.toLowerCase();
    var matches = projects.filter(function (p) {
      return p.name.toLowerCase().indexOf(needle) !== -1 || p.slug.indexOf(needle) !== -1;
    });
    if (!matches.length) {
      print('no project named "' + query + '" \u2014 try projects', 'pt-dim');
      return;
    }
    var p = matches[0];
    var href = which === 'info' ? (p.info || p.link) : (p.link || p.info);
    if (!href) {
      print('no link for ' + p.name, 'pt-dim');
      return;
    }
    print((which === 'info' ? 'opening info: ' : 'opening: ') + p.name, 'pt-ok');
    window.location.href = href;
  }

  /* ---- hidden compose flow ---- */
  function resetCompose() {
    compose.reset();
    composeStep = 1;
    if (codeRow) codeRow.hidden = true;
    if (codeEl) codeEl.value = '';
    if (sendBtn) sendBtn.textContent = 'Continue';
    if (hintEl) hintEl.textContent = '';
    if (toEl) toEl.disabled = false;
    if (subjectEl) subjectEl.disabled = false;
    if (bodyEl) bodyEl.disabled = false;
    if (codeEl) codeEl.disabled = false;
  }

  function openCompose() {
    panel.hidden = false;
    compose.hidden = false;
    resetCompose();
    if (toEl) toEl.focus();
  }

  function closeCompose() {
    compose.hidden = true;
    resetCompose();
    input.focus();
  }

  if (compose) {
    compose.addEventListener('submit', function (e) {
      e.preventDefault();
      if (sending) return;

      if (composeStep === 1) {
        var to = toEl ? toEl.value.trim() : '';
        var subject = subjectEl ? subjectEl.value.trim() : '';
        var text = bodyEl ? bodyEl.value.trim() : '';
        if (!EMAIL_RE.test(to)) {
          if (hintEl) hintEl.textContent = 'enter a valid to address';
          if (toEl) toEl.focus();
          return;
        }
        if (!subject) {
          if (hintEl) hintEl.textContent = 'add a subject';
          if (subjectEl) subjectEl.focus();
          return;
        }
        if (!text) {
          if (hintEl) hintEl.textContent = 'write a message';
          if (bodyEl) bodyEl.focus();
          return;
        }
        composeStep = 2;
        if (toEl) toEl.disabled = true;
        if (subjectEl) subjectEl.disabled = true;
        if (bodyEl) bodyEl.disabled = true;
        if (codeRow) codeRow.hidden = false;
        if (sendBtn) sendBtn.textContent = 'Send';
        if (hintEl) hintEl.textContent = 'enter the 6-digit code from Authy';
        if (codeEl) {
          codeEl.value = '';
          codeEl.focus();
        }
        return;
      }

      var code = codeEl ? codeEl.value.trim() : '';
      if (!/^\d{6}$/.test(code)) {
        if (hintEl) hintEl.textContent = 'code must be 6 digits';
        if (codeEl) codeEl.focus();
        return;
      }

      sending = true;
      if (sendBtn) sendBtn.disabled = true;
      if (cancelBtn) cancelBtn.disabled = true;
      if (hintEl) hintEl.textContent = 'sending\u2026';

      var payload = {
        to: toEl ? toEl.value.trim() : '',
        subject: subjectEl ? subjectEl.value.trim() : '',
        body: bodyEl ? bodyEl.value : '',
        code: code
      };

      fetch('/api/mail/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (data) {
            return { status: res.status, data: data };
          });
        })
        .then(function (r) {
          if (r.status === 200 && r.data && r.data.ok) {
            compose.hidden = true;
            resetCompose();
            print('message sent.', 'pt-ok');
            input.focus();
          } else {
            if (r.status === 401) {
              if (hintEl) hintEl.textContent = 'invalid or expired code';
              if (codeEl) {
                codeEl.value = '';
                codeEl.focus();
              }
            } else if (r.status === 429) {
              if (hintEl) hintEl.textContent = 'too many attempts \u2014 wait a bit';
            } else if (r.status === 503) {
              if (hintEl) hintEl.textContent = 'mail is not configured yet';
            } else {
              if (hintEl) hintEl.textContent = 'could not send \u2014 try again';
            }
            print('send failed.', 'pt-err');
          }
        })
        .catch(function () {
          if (hintEl) hintEl.textContent = 'network error \u2014 try again';
          print('send failed.', 'pt-err');
        })
        .then(function () {
          sending = false;
          if (sendBtn) sendBtn.disabled = false;
          if (cancelBtn) cancelBtn.disabled = false;
        });
    });

    if (cancelBtn) cancelBtn.addEventListener('click', closeCompose);
  }

  function runCommand(raw) {
    var cmd = raw.trim();
    if (!cmd) return;
    var lower = cmd.toLowerCase();

    if (lower === MAIL_COMMAND) {
      openCompose();
      return;
    }

    print('> ' + cmd, 'pt-dim');

    if (lower === 'clear') {
      clearOutput();
      return;
    }
    if (lower === 'help' || lower === '?') {
      showHelp();
      return;
    }
    if (lower === 'projects') {
      listProjects();
      return;
    }
    if (lower === 'about') {
      print('purrguy.me \u2014 projects, tools & experiments. hand-built, no tracking, no ads.');
      return;
    }
    if (lower.indexOf('open ') === 0) {
      openProject(cmd.slice(5).trim(), 'open');
      return;
    }
    if (lower.indexOf('info ') === 0) {
      openProject(cmd.slice(5).trim(), 'info');
      return;
    }
    print('unknown command \u2014 try help', 'pt-dim');
  }

  bar.addEventListener('submit', function (e) {
    e.preventDefault();
    var raw = input.value.trim();
    if (!raw) return;
    input.value = '';
    if (raw.toLowerCase() !== MAIL_COMMAND) {
      historyList.push(raw);
      if (historyList.length > 50) historyList.shift();
    }
    historyIdx = historyList.length;
    runCommand(raw);
  });

  bar.addEventListener('click', function () {
    input.focus();
  });

  input.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowUp') {
      if (!historyList.length) return;
      e.preventDefault();
      historyIdx = Math.max(0, historyIdx - 1);
      input.value = historyList[historyIdx] || '';
      var end = input.value.length;
      setTimeout(function () { input.setSelectionRange(end, end); }, 0);
    } else if (e.key === 'ArrowDown') {
      if (!historyList.length) return;
      e.preventDefault();
      historyIdx = Math.min(historyList.length, historyIdx + 1);
      input.value = historyList[historyIdx] || '';
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (compose && !compose.hidden) {
        closeCompose();
      } else if (!panel.hidden) {
        clearOutput();
      }
      return;
    }
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var t = e.target;
      var tag = t && t.tagName ? t.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)) return;
      e.preventDefault();
      input.focus();
    }
  });
})();

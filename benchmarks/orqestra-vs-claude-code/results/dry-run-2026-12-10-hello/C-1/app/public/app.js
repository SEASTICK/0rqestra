'use strict';

(function () {
  var nameInput = document.getElementById('name');
  var greetButton = document.getElementById('greet');
  var greetingEl = document.getElementById('greeting');

  function show(text) {
    greetingEl.textContent = text;
  }

  async function greet() {
    var value = nameInput.value.trim();
    var url = '/api/hello';
    if (value !== '') {
      url += '?name=' + encodeURIComponent(value);
    }

    var response;
    try {
      response = await fetch(url, { headers: { Accept: 'application/json' } });
    } catch (err) {
      show('Could not reach the server');
      return;
    }

    var data = null;
    try {
      data = await response.json();
    } catch (err) {
      data = null;
    }

    if (response.ok && data && typeof data.message === 'string') {
      show(data.message);
    } else if (data && typeof data.error === 'string') {
      show(data.error);
    } else {
      show('Unexpected response from the server (status ' + response.status + ')');
    }
  }

  greetButton.addEventListener('click', function () {
    greet();
  });

  nameInput.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      greet();
    }
  });
})();
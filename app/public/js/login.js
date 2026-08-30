// Script externe (et non en ligne) pour permettre une CSP sans 'unsafe-inline'.
(function () {
  // La page de connexion suit le theme choisi dans le dashboard.
  if (localStorage.getItem('nepting-theme') === 'light') {
    document.body.classList.add('light');
  }

  var error = new URLSearchParams(window.location.search).get('error');
  if (!error) return;

  var el = document.getElementById('loginError');
  if (!el) return;
  el.textContent = error === 'rate'
    ? 'Trop de tentatives, reessayez dans quelques minutes'
    : 'Identifiants incorrects';
  el.style.display = 'block';
})();

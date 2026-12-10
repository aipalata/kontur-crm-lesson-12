// Прямое открытие HTML не запускает API и модули приложения.
// Обычный script (без type=module) работает и при открытии локального файла.
if (window.location.protocol === 'file:') {
  window.location.replace('http://127.0.0.1:3012/');
}

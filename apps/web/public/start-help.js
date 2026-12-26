// Old JavaScript on purpose: this must still run where the app itself is too new for the phone.
(function () {
  function help() {
    var root = document.getElementById("root");
    if (!root || root.childNodes.length) return;
    root.innerHTML =
      '<div role="alert" style="max-width:26rem;margin:0 auto;padding:4rem 1.5rem;font:1.1rem/1.5 sans-serif">' +
      "<h1>Daybook could not start</h1><p>The part of this phone that shows Daybook is probably too old.</p>" +
      "<p>Open the Play Store, search for <b>Android System WebView</b> and tap Update. Do the same for <b>Chrome</b>. " +
      "Then open Daybook again. In a browser, update the browser.</p><p>Nothing you saved is lost.</p></div>";
  }
  window.addEventListener("error", function (event) {
    if (event.message) setTimeout(help, 500);
  });
  setTimeout(help, 20000);
})();

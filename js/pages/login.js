"use strict";

/* Only ever follow links back to our own pages, never to another site */
function safeNext() {
  const next = new URLSearchParams(location.search).get("next") || "";
  return /^[A-Za-z0-9_-]+\.html(\?[A-Za-z0-9_\-=&%.]*)?$/.test(next) ? next : "";
}

function goAfterLogin(user) {
  location.href = safeNext() || (user.role === "customer" ? "index.html" : "dashboard.html");
}

function selectTab(which) {
  const login = which === "login";
  $("#tabs").hidden = false;
  $("#tab-login").setAttribute("aria-selected", String(login));
  $("#tab-register").setAttribute("aria-selected", String(!login));
  $("#login-form").hidden = !login;
  $("#register-form").hidden = login;
  $("#forgot-form").hidden = true;
  $("#reset-form").hidden = true;
}

function showPasswordForm(which) {
  $("#tabs").hidden = true;
  $("#login-form").hidden = true;
  $("#register-form").hidden = true;
  $("#forgot-form").hidden = which !== "forgot";
  $("#reset-form").hidden = which !== "reset";
}

async function submit(form, errorBox, action) {
  errorBox.textContent = "";
  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    const result = await action();
    if (result.needsEmailConfirmation) {
      errorBox.textContent = "Account created. Check your email to confirm it, then log in.";
      button.disabled = false;
      return;
    }
    const { user } = result;
    goAfterLogin(user);
  } catch (err) {
    errorBox.textContent = err.message;
    button.disabled = false;
  }
}

$("#tab-login").addEventListener("click", () => selectTab("login"));
$("#tab-register").addEventListener("click", () => selectTab("register"));
$("#forgot-link").addEventListener("click", () => {
  $("#forgot-email").value = $("#login-email").value;
  showPasswordForm("forgot");
});
$("#back-to-login").addEventListener("click", () => selectTab("login"));

$("#login-form").addEventListener("submit", e => {
  e.preventDefault();
  submit(e.target, $("#login-error"), () => api.login($("#login-email").value, $("#login-password").value));
});

$("#register-form").addEventListener("submit", e => {
  e.preventDefault();
  submit(e.target, $("#register-error"), () => api.register($("#reg-name").value, $("#reg-email").value, $("#reg-password").value));
});

$("#forgot-form").addEventListener("submit", async e => {
  e.preventDefault();
  const form = e.target;
  const button = form.querySelector("button[type=submit]");
  const errorBox = $("#forgot-error");
  errorBox.textContent = "";
  $("#forgot-status").textContent = "";
  button.disabled = true;
  try {
    await api.requestPasswordReset($("#forgot-email").value);
    $("#forgot-status").textContent = "If an account exists for that email, a password reset link will arrive shortly.";
  } catch (err) {
    errorBox.textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

$("#reset-form").addEventListener("submit", async e => {
  e.preventDefault();
  const form = e.target;
  const button = form.querySelector("button[type=submit]");
  const errorBox = $("#reset-error");
  errorBox.textContent = "";
  button.disabled = true;
  try {
    const password = $("#reset-password").value;
    if (password !== $("#reset-password-confirm").value) throw new Error("Passwords do not match.");
    const { user } = await api.resetPassword(password);
    goAfterLogin(user);
  } catch (err) {
    errorBox.textContent = err.message;
    button.disabled = false;
  }
});

(async function init() {
  const mode = new URLSearchParams(location.search).get("mode");
  if (mode === "reset") {
    showPasswordForm("reset");
    try {
      if (!await api.hasSession()) {
        $("#reset-error").textContent = "This reset link is invalid or expired. Request a new password reset link.";
      }
    } catch (err) {
      $("#reset-error").textContent = err.message;
    }
    return;
  }
  if (mode === "forgot") showPasswordForm("forgot");
  try {
    await initApp();
    if (currentUser) goAfterLogin(currentUser);
  } catch { /* the forms still work */ }
})();

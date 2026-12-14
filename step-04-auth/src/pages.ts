/**
 * Minimal sign-in page the OAuth authorize flow redirects to.
 *
 * Better Auth redirects unauthenticated clients to `/sign-in` with the signed
 * authorize query still in the URL. After sign-in or sign-up sets the session
 * cookie, sending the browser back to `/api/auth/oauth2/authorize` with that
 * same query resumes the OAuth flow.
 */
export function signInPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in to Stockroom Notes</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; }
    label { display: block; margin: 0.75rem 0 0.25rem; }
    input { width: 100%; padding: 0.5rem; box-sizing: border-box; }
    button { margin-top: 1rem; margin-right: 0.5rem; padding: 0.5rem 1rem; }
    #error { color: #b00020; white-space: pre-wrap; }
  </style>
</head>
<body>
  <h1>Sign in to Stockroom Notes</h1>
  <form id="form">
    <label>Name (for a new account)
      <input name="name" autocomplete="name">
    </label>
    <label>Email
      <input name="email" type="email" autocomplete="email" required>
    </label>
    <label>Password
      <input name="password" type="password" autocomplete="current-password" required minlength="8">
    </label>
    <button type="submit" data-action="sign-in">Sign in</button>
    <button type="submit" data-action="sign-up">Create account</button>
  </form>
  <p id="error" role="alert"></p>
  <script>
    const form = document.getElementById("form");
    const error = document.getElementById("error");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      error.textContent = "";
      const action = event.submitter && event.submitter.dataset.action === "sign-up" ? "sign-up" : "sign-in";
      const data = new FormData(form);
      const email = String(data.get("email") || "");
      const body = { email, password: String(data.get("password") || "") };
      if (action === "sign-up") body.name = String(data.get("name") || email.split("@")[0]);
      const endpoint = action === "sign-up" ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const text = await response.text();
        error.textContent = text || "Sign-in failed. Check your email and password.";
        return;
      }
      window.location.href = "/api/auth/oauth2/authorize?" + window.location.search.slice(1);
    });
  </script>
</body>
</html>`;
}

/**
 * Minimal consent page. The authorize flow redirects here with the signed
 * authorize query, which the page posts back to Better Auth's consent endpoint.
 */
export function consentPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Authorize access to Stockroom Notes</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 30rem; margin: 3rem auto; padding: 0 1rem; }
    dt { font-weight: 600; margin-top: 0.75rem; }
    dd { margin: 0.25rem 0 0 0; word-break: break-word; }
    button { margin-top: 1rem; margin-right: 0.5rem; padding: 0.5rem 1rem; }
    #error { color: #b00020; white-space: pre-wrap; }
  </style>
</head>
<body>
  <h1>Authorize access to Stockroom Notes</h1>
  <p>An app wants to use your Stockroom Notes account.</p>
  <dl>
    <dt>App (client ID)</dt>
    <dd id="client"></dd>
    <dt>Requested scopes</dt>
    <dd id="scopes"></dd>
  </dl>
  <button type="button" id="accept">Allow</button>
  <button type="button" id="deny">Deny</button>
  <p id="error" role="alert"></p>
  <script>
    const params = new URLSearchParams(window.location.search);
    document.getElementById("client").textContent = params.get("client_id") || "(unknown)";
    document.getElementById("scopes").textContent = params.get("scope") || "(none)";
    const error = document.getElementById("error");
    async function decide(accept) {
      error.textContent = "";
      const response = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accept, oauth_query: window.location.search.slice(1) }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.url) {
        error.textContent = body.error_description || body.error || "Could not record your choice.";
        return;
      }
      window.location.href = body.url;
    }
    document.getElementById("accept").addEventListener("click", () => decide(true));
    document.getElementById("deny").addEventListener("click", () => decide(false));
  </script>
</body>
</html>`;
}

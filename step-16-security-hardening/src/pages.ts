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
  <title>Sign in to Stockroom Sales</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; }
    label { display: block; margin: 0.75rem 0 0.25rem; }
    input { width: 100%; padding: 0.5rem; box-sizing: border-box; }
    button { margin-top: 1rem; margin-right: 0.5rem; padding: 0.5rem 1rem; }
    #error { color: #b00020; white-space: pre-wrap; }
  </style>
</head>
<body>
  <h1>Sign in to Stockroom Sales</h1>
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
  <title>Authorize access to Stockroom Sales</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 30rem; margin: 3rem auto; padding: 0 1rem; }
    dt { font-weight: 600; margin-top: 0.75rem; }
    dd { margin: 0.25rem 0 0 0; word-break: break-word; }
    label { display: block; margin: 0.5rem 0; }
    button { margin-top: 1rem; margin-right: 0.5rem; padding: 0.5rem 1rem; }
    #error { color: #b00020; white-space: pre-wrap; }
  </style>
</head>
<body>
  <h1>Authorize access to Stockroom Sales</h1>
  <p>An app wants to use your Stockroom Sales account.</p>
  <dl>
    <dt>App (client ID)</dt>
    <dd id="client"></dd>
    <dt>You will be sent back to</dt>
    <dd id="redirect"></dd>
  </dl>
  <p>Continue only if you recognise that address. Untick anything this app should not do:</p>
  <div id="scopes"></div>
  <button type="button" id="accept">Allow</button>
  <button type="button" id="deny">Deny</button>
  <p id="error" role="alert"></p>
  <script>
    const params = new URLSearchParams(window.location.search);
    document.getElementById("client").textContent = params.get("client_id") || "(unknown)";
    // The code goes to this address, so it says more than the app's own name.
    let redirect = "(unknown)";
    try { redirect = new URL(params.get("redirect_uri")).host; } catch {}
    document.getElementById("redirect").textContent = redirect;
    const labels = {
      "mcp:read": "Read your company's sales data (always needed)",
      "mcp:write": "Create orders, imports, reports and alerts",
      "mcp:admin": "Manage members, policies and settings, if you are an admin",
    };
    const requested = (params.get("scope") || "").split(" ").filter(Boolean);
    for (const scope of requested.filter((name) => labels[name])) {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = scope;
      box.checked = true;
      box.disabled = scope === "mcp:read";
      label.append(box, " " + labels[scope]);
      document.getElementById("scopes").append(label);
    }
    const error = document.getElementById("error");
    async function decide(accept) {
      error.textContent = "";
      const boxes = [...document.querySelectorAll("#scopes input")];
      const refused = new Set(boxes.filter((box) => !box.checked).map((box) => box.value));
      const response = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accept,
          scope: requested.filter((name) => !refused.has(name)).join(" "),
          oauth_query: window.location.search.slice(1),
        }),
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

export function selectCompanyPage(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Select a company</title>
<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}button{display:block;width:100%;margin:.75rem 0;padding:.75rem;text-align:left}#error{color:#b00020}</style>
</head><body>
<h1>Select a company</h1>
<p>This choice is fixed in the connector token. Disconnect and reconnect to switch later.</p>
<div id="companies">Loading…</div>
<button type="button" id="another-account">Sign out and use another account</button>
<p id="error" role="alert"></p>
<script>
const companies = document.getElementById("companies");
const error = document.getElementById("error");
async function load() {
  const response = await fetch("/companies");
  const body = await response.json().catch(() => ({}));
  if (!response.ok) { error.textContent = body.error || "Could not load companies."; return; }
  companies.textContent = "";
  for (const company of body.companies) {
    const button = document.createElement("button");
    button.textContent = company.name + " (" + company.role + ", " + company.tier + ")";
    button.addEventListener("click", () => select(company.id));
    companies.appendChild(button);
  }
}
async function select(organizationId) {
  error.textContent = "";
  const selected = await fetch("/select-company", {
    method: "POST", headers: {"content-type":"application/json"},
    body: JSON.stringify({ organizationId })
  });
  if (!selected.ok) { error.textContent = (await selected.json()).error || "Selection failed."; return; }
  const continued = await fetch("/api/auth/oauth2/continue", {
    method: "POST", headers: {"content-type":"application/json"},
    body: JSON.stringify({ postLogin: true, oauth_query: window.location.search.slice(1) })
  });
  const body = await continued.json().catch(() => ({}));
  if (!continued.ok || !body.url) { error.textContent = body.error_description || body.error || "Could not continue."; return; }
  window.location.href = body.url;
}
document.getElementById("another-account").addEventListener("click", async () => {
  error.textContent = "";
  const response = await fetch("/api/auth/sign-out", { method: "POST" });
  if (!response.ok) {
    error.textContent = "Could not sign out. Try opening the connector in a private browser window.";
    return;
  }
  window.location.href = "/sign-in" + window.location.search;
});
load();
</script></body></html>`;
}

export function acceptInvitationPage(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Accept company invitation</title>
<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem}input,button{padding:.6rem}input{width:100%;box-sizing:border-box}#message{white-space:pre-wrap}</style>
</head><body><h1>Accept company invitation</h1>
<p>Sign in first with the verified email address that was invited.</p>
<form id="form"><label>Invitation ID <input id="id" required></label><button>Accept</button></form>
<p id="message" role="status"></p>
<script>
const id = document.getElementById("id");
id.value = new URLSearchParams(location.search).get("id") || "";
document.getElementById("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const response = await fetch("/accept-invitation", {
    method:"POST", headers:{"content-type":"application/json"},
    body:JSON.stringify({ invitationId:id.value })
  });
  const body = await response.json().catch(() => ({}));
  document.getElementById("message").textContent = body.message || body.error || "Request failed.";
});
</script></body></html>`;
}

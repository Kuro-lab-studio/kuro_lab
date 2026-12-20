const ERROR_IMAGE_URL = "https://http.cat/500";

function errorHeaders(contentType) {
  return {
    "Content-Type": contentType,
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-KURO-Error-Code": "500",
    "Vary": "Accept"
  };
}

/**
 * Creates a safe 500 response. Browser document navigations receive the shared
 * KUROLAB error page; API and asset requests keep a machine-readable response.
 */
export function createKuro500Response(request) {
  const url = new URL(request.url);
  const accept = String(request.headers.get("Accept") || "").toLowerCase();
  const isDocumentRequest =
    (request.method === "GET" || request.method === "HEAD") &&
    accept.includes("text/html") &&
    !/^\/(?:api|functions)(?:\/|$)/i.test(url.pathname);

  if (!isDocumentRequest) {
    const body = JSON.stringify({
      ok: false,
      error: "internal_server_error",
      message: "サーバー内部でエラーが発生しました。",
      status: 500
    });
    return new Response(request.method === "HEAD" ? null : body, {
      status: 500,
      headers: errorHeaders("application/json; charset=utf-8")
    });
  }

  const html = `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <meta name="theme-color" content="#f5f7fb">
  <title>500 - サーバーエラー | KURO Lab</title>
  <style>
    :root{color-scheme:light; font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans JP",sans-serif}
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;display:grid;place-items:center;padding:28px 18px;background:#f5f7fb;color:#17243b}
    main{width:min(100%,620px);padding:clamp(24px,5vw,42px);border:1px solid #e3e9f2;border-radius:24px;background:#fff;box-shadow:0 18px 55px rgba(30,55,90,.09);text-align:center}
    .brand{margin:0 0 20px;color:#65758d;font-size:12px;font-weight:800;letter-spacing:.16em}
    .code{display:inline-flex;align-items:center;justify-content:center;margin:0 0 14px;padding:7px 12px;border-radius:999px;background:#fff1f0;color:#c2413b;font-size:12px;font-weight:800;letter-spacing:.08em}
    h1{margin:0;font-size:clamp(23px,5vw,32px);line-height:1.35}
    .message{margin:12px 0 22px;color:#58677d;font-size:14px;line-height:1.9}
    .cat{display:block;width:min(100%,420px);max-height:270px;object-fit:contain;margin:0 auto 24px;border-radius:14px}
    .actions{display:flex;flex-wrap:wrap;justify-content:center;gap:10px}
    .actions a{display:inline-flex;min-height:44px;align-items:center;justify-content:center;padding:0 20px;border:1px solid #d8e0eb;border-radius:12px;color:#263951;text-decoration:none;font-size:14px;font-weight:700}
    .actions a.primary{border-color:#245bd6;background:#245bd6;color:#fff}
    .foot{margin:22px 0 0;color:#8995a7;font-size:11px}
  </style>
</head>
<body>
  <main>
    <p class="brand">KURO LAB</p>
    <p class="code">ERROR 500 · INTERNAL SERVER ERROR</p>
    <h1>サーバー内部でエラーが発生しました</h1>
    <p class="message">申し訳ありません。サーバー側で問題が発生しました。<br>しばらくしてから、もう一度お試しください。</p>
    <img class="cat" src="${ERROR_IMAGE_URL}" alt="HTTP 500 Internal Server Error - HTTP Cats" referrerpolicy="no-referrer">
    <div class="actions">
      <a class="primary" href="">もう一度読み込む</a>
      <a href="/">KURO Labトップへ</a>
    </div>
    <p class="foot">エラーコード：500</p>
  </main>
</body>
</html>`;

  return new Response(request.method === "HEAD" ? null : html, {
    status: 500,
    headers: {
      ...errorHeaders("text/html; charset=utf-8"),
      "Content-Security-Policy": "default-src 'none'; img-src https://http.cat; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    }
  });
}

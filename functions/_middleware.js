const CREDIT_CSS = '<link rel="stylesheet" href="/assets/css/kuro-development-credit.css?v=20261219">';
const CREDIT_MARKUP = "<footer class=\"kuro-development-credit\">\n  <span>開発元：<strong>KUROLAB</strong></span>\n  <a href=\"https://kurolab.cc.cd/about/\" aria-label=\"KUROLABの開発元・サービス情報\">KUROLABについて</a>\n</footer>";

function shouldAddDeveloperCredit(request, response, pathname) {
  if (request.method !== "GET") return false;
  if (response.status < 200 || response.status >= 400) return false;
  if (!(response.headers.get("content-type") || "").toLowerCase().includes("text/html")) return false;
  // Do not add site chrome inside user-published games or raw game canvases.
  if (pathname.startsWith("/game-source/published/")) return false;
  return true;
}

export async function onRequest(context) {
  const response = await context.next();
  const url = new URL(context.request.url);
  if (!shouldAddDeveloperCredit(context.request, response, url.pathname)) {
    return response;
  }

  return new HTMLRewriter()
    .on("head", {
      element(element) {
        element.append(CREDIT_CSS, { html: true });
      }
    })
    .on("body", {
      element(element) {
        element.append(CREDIT_MARKUP, { html: true });
      }
    })
    .transform(response);
}

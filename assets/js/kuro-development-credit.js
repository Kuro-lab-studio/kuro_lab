(() => {
  "use strict";

  const mountCredit = () => {
    if (!document.body || document.querySelector("[data-kuro-development-credit]")) return;

    const credit = document.createElement("div");
    credit.className = "kuro-development-credit";
    credit.dataset.kuroDevelopmentCredit = "true";
    credit.setAttribute("aria-label", "開発元情報");

    const label = document.createElement("span");
    label.append(document.createTextNode("開発元："));
    const brand = document.createElement("strong");
    brand.textContent = "KUROLAB";
    label.append(brand);

    const about = document.createElement("a");
    about.href = "https://kurolab.cc.cd/about/";
    about.textContent = "KUROLABについて";
    about.setAttribute("aria-label", "KUROLABの開発元・サービス情報");

    credit.append(label, about);

    const footers = document.querySelectorAll("footer");
    const target = footers.length ? footers[footers.length - 1] : document.body;
    target.append(credit);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountCredit, { once: true });
  } else {
    mountCredit();
  }
})();

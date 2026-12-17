(() => {
  "use strict";

  const numberSelector = [
    ".num", ".big", ".value", ".related-price", ".fx-rate",
    ".change", ".fx-change", ".share-kpi strong", ".share-breakdown b",
    ".company-values strong", ".offer-stats b", ".kpi strong",
    ".stat .value", ".stat-value", ".money", ".amount", ".balance"
  ].join(",");
  const excludedSelector = "script,style,noscript,textarea,option,svg,.market-decimal";
  const decimalPattern = /(\d[\d,]*)(\.\d+)(?![\d])/g;

  const style = document.createElement("style");
  style.id = "market-decimal-size-style";
  style.textContent = ".market-decimal{font-size:80%;font-weight:inherit;letter-spacing:inherit;line-height:inherit;vertical-align:baseline;font-variant-numeric:tabular-nums;}";
  (document.head || document.documentElement).appendChild(style);

  const canvasPrototype = window.CanvasRenderingContext2D && window.CanvasRenderingContext2D.prototype;
  if (canvasPrototype && !canvasPrototype.__marketDecimalFillText) {
    const originalFillText = canvasPrototype.fillText;
    Object.defineProperty(canvasPrototype, "__marketDecimalFillText", { value: true });

    canvasPrototype.fillText = function (text, x, y, maxWidth) {
      const value = String(text);
      if (arguments.length > 3 || !value.includes(".")) return originalFillText.apply(this, arguments);

      const matches = Array.from(value.matchAll(decimalPattern));
      if (!matches.length) return originalFillText.apply(this, arguments);

      const baseFont = this.font;
      const fontSizePattern = /(\d+(?:\.\d+)?)px/;
      if (!fontSizePattern.test(baseFont)) return originalFillText.apply(this, arguments);
      const smallFont = baseFont.replace(fontSizePattern, (_, size) => (Number(size) * 0.8) + "px");

      const runs = [];
      let cursor = 0;
      for (const match of matches) {
        const integerEnd = match.index + match[1].length;
        if (integerEnd > cursor) runs.push({ text: value.slice(cursor, integerEnd), small: false });
        runs.push({ text: match[2], small: true });
        cursor = match.index + match[0].length;
      }
      if (cursor < value.length) runs.push({ text: value.slice(cursor), small: false });

      let totalWidth = 0;
      for (const run of runs) {
        this.font = run.small ? smallFont : baseFont;
        run.width = this.measureText(run.text).width;
        totalWidth += run.width;
      }

      const previousAlign = this.textAlign;
      let drawX = x;
      if (previousAlign === "center") drawX -= totalWidth / 2;
      else if (previousAlign === "right" || previousAlign === "end") drawX -= totalWidth;
      this.textAlign = "left";

      try {
        for (const run of runs) {
          this.font = run.small ? smallFont : baseFont;
          originalFillText.call(this, run.text, drawX, y);
          drawX += run.width;
        }
      } finally {
        this.font = baseFont;
        this.textAlign = previousAlign;
      }
    };
  }

  function formatTextNode(node) {
    const parent = node.parentElement;
    if (!parent || parent.closest(excludedSelector) || !parent.closest(numberSelector)) return;

    const value = node.nodeValue || "";
    if (!value.includes(".")) return;

    const matches = Array.from(value.matchAll(decimalPattern));
    if (!matches.length) return;

    const fragment = document.createDocumentFragment();
    let cursor = 0;

    for (const match of matches) {
      const start = match.index;
      if (start > cursor) fragment.appendChild(document.createTextNode(value.slice(cursor, start)));
      fragment.appendChild(document.createTextNode(match[1]));

      const fraction = document.createElement("span");
      fraction.className = "market-decimal";
      fraction.textContent = match[2];
      fragment.appendChild(fraction);

      cursor = start + match[0].length;
    }

    if (cursor < value.length) fragment.appendChild(document.createTextNode(value.slice(cursor)));
    node.parentNode.replaceChild(fragment, node);
  }

  function processSubtree(root) {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) {
      formatTextNode(root);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    if (root.nodeType === Node.ELEMENT_NODE && (root.matches(excludedSelector) || root.closest(".market-decimal"))) return;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) textNodes.push(node);
    for (const textNode of textNodes) formatTextNode(textNode);
  }

  processSubtree(document.body);

  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "characterData") {
        formatTextNode(record.target);
        continue;
      }
      if (record.type === "attributes") {
        processSubtree(record.target);
        continue;
      }
      for (const addedNode of record.addedNodes) processSubtree(addedNode);
    }
  });

  observer.observe(document.body || document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class"]
  });
})();
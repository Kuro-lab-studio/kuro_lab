/* Shared industry selector for KURO MARKET company creation and profile editing. */
(function () {
  "use strict";

  const groups = [
    { label: "農林水産・食品", items: [
      "農業", "畜産", "水産", "林業", "農業資材", "種苗・園芸", "食品", "食品加工",
      "飲料", "外食・レストラン", "食品卸", "食品小売", "冷凍・冷蔵", "その他農林水産"
    ]},
    { label: "素材・化学", items: [
      "化学", "石油・石炭", "鉄鋼", "非鉄金属", "金属製品", "ガラス・土石", "セメント",
      "紙・パルプ", "繊維", "ゴム・樹脂", "プラスチック", "塗料・インキ",
      "電子材料", "半導体材料", "その他素材"
    ]},
    { label: "機械・電機・自動車", items: [
      "総合電機", "半導体", "電子部品", "精密機器", "産業機械", "工作機械", "ロボット",
      "自動車", "自動車部品", "二輪車", "航空機", "造船", "鉄道車両", "医療機器",
      "事務機器", "家電", "その他製造"
    ]},
    { label: "IT・通信・デジタル", items: [
      "ソフトウェア", "SaaS", "ITサービス", "AI・機械学習", "クラウド", "データセンター",
      "サイバーセキュリティ", "通信キャリア", "通信設備", "インターネット", "検索・SNS",
      "EC・ネット通販", "ゲーム", "アニメ・キャラクター", "映像・映画", "音楽・音声",
      "出版・電子書籍", "放送・テレビ", "広告・マーケティング", "Webメディア",
      "その他IT・メディア"
    ]},
    { label: "金融・保険・不動産", items: [
      "銀行", "証券", "保険", "リース", "クレジット・決済", "資産運用", "投資会社",
      "フィンテック", "不動産開発", "住宅不動産", "不動産賃貸", "不動産仲介",
      "不動産管理", "REIT", "その他金融・不動産"
    ]},
    { label: "商社・小売・流通", items: [
      "総合商社", "専門商社", "卸売", "百貨店", "スーパー", "コンビニ", "ドラッグストア",
      "家電量販店", "アパレル小売", "家具・インテリア", "スポーツ用品", "生活雑貨",
      "ペット用品", "通販・カタログ", "物流", "倉庫", "宅配", "その他小売・流通"
    ]},
    { label: "建設・エネルギー・インフラ", items: [
      "建設", "ゼネコン", "土木", "住宅建設", "リフォーム", "設備工事", "プラント建設",
      "建材", "住宅設備", "電力", "ガス", "水道", "再生可能エネルギー", "太陽光・風力",
      "蓄電池", "石油・天然ガス", "鉱業", "資源開発", "環境・リサイクル", "その他インフラ"
    ]},
    { label: "運輸・観光・サービス", items: [
      "鉄道", "バス", "航空", "海運", "陸運・トラック", "港湾・運輸", "旅行",
      "ホテル・宿泊", "観光・レジャー", "テーマパーク", "娯楽・イベント", "人材・派遣",
      "教育", "医療・介護", "警備", "清掃・ビル管理", "コンサルティング",
      "専門サービス", "美容・健康", "フィットネス", "冠婚葬祭", "家事支援",
      "その他サービス"
    ]},
    { label: "医療・健康・教育", items: [
      "医薬品", "バイオテクノロジー", "創薬支援", "医療サービス", "病院・クリニック",
      "介護・福祉", "健康食品", "ヘルスケアIT", "予防・検査", "教育サービス",
      "学習塾・スクール", "保育・子育て", "資格・研修", "その他医療・教育"
    ]},
    { label: "研究・宇宙・その他", items: [
      "宇宙・航空宇宙", "防衛・航空", "研究開発", "大学・教育研究", "総合企業",
      "持株会社", "事業投資", "ベンチャーキャピタル", "非営利・公益", "行政・公共",
      "複合サービス", "その他"
    ]}
  ];

  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);

  function select(id, currentValue) {
    const current = String(currentValue ?? "").trim() || "その他";
    const known = groups.some(group => group.items.includes(current));
    const legacy = known ? "" :
      '<option value="' + escapeHtml(current) + '" selected>現在の業種：' + escapeHtml(current) + "</option>";
    const options = groups.map(group =>
      '<optgroup label="' + escapeHtml(group.label) + '">' +
      group.items.map(item =>
        '<option value="' + escapeHtml(item) + '"' + (item === current ? " selected" : "") + ">" +
        escapeHtml(item) + "</option>"
      ).join("") +
      "</optgroup>"
    ).join("");
    return '<select id="' + escapeHtml(id) + '" autocomplete="off">' + legacy + options + "</select>";
  }

  window.KuroMarketIndustryOptions = Object.freeze({
    groups: groups.map(group => Object.freeze({ label: group.label, items: Object.freeze(group.items.slice()) })),
    count: groups.reduce((total, group) => total + group.items.length, 0),
    select
  });
})();

// The site's neutral entry page: one card to each page below it. It knows nothing of the pages' contents and they know
// nothing of it (no links back). The language is the browser's (English, German or Russian, else English); the texts of
// the page are here, none in index.html. The German name of the Alliance Duel is the game's own, the Russian one is not.
const TEXTS = {
  en: {
    title: 'Last Asylum: Plague',
    duel: { name: 'Alliance Duel', text: 'The daily rankings of the Alliance Duel, week by week.' },
    squads: { name: 'Squad ranking', text: "The alliance's strongest squads, with their history." },
  },
  de: {
    title: 'Last Asylum: Plague',
    duel: { name: 'Allianz-Duell', text: 'Die täglichen Ranglisten des Allianz-Duells, Woche für Woche.' },
    squads: { name: 'Truppen-Rangliste', text: 'Die stärksten Truppen der Allianz, mit ihrem Verlauf.' },
  },
  ru: {
    title: 'Last Asylum: Plague',
    duel: { name: 'Дуэль альянсов', text: 'Ежедневные рейтинги Дуэли альянсов по неделям.' },
    squads: { name: 'Рейтинг отрядов', text: 'Сильнейшие отряды альянса и их история.' },
  },
};

const codes = Object.keys(TEXTS);
const preferred = (navigator.languages || [navigator.language]).map((tag) => String(tag).toLowerCase().split('-')[0]);
const lang = preferred.find((code) => codes.includes(code)) ?? 'en';
const text = TEXTS[lang];

document.documentElement.lang = lang;
document.title = text.title;
document.querySelectorAll('[data-i18n]').forEach((node) => {
  node.textContent = node.dataset.i18n.split('.').reduce((value, part) => value[part], text);
});

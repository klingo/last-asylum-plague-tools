// The site's neutral entry page: one card to each page below it, and one to the Plunder Watch, a Cloudflare Worker with
// an address of its own (PLUNDER_URL: the card stays hidden while it is empty). It knows nothing of the pages' contents
// and they know nothing of it (no links back). The language is the browser's (English, German or Russian, else English); the texts of
// the page are here, none in index.html. The German name of the Alliance Duel is the game's own, the Russian one is not.
const PLUNDER_URL = 'https://last-asylum-plunder-watch.klingo.workers.dev';

const TEXTS = {
  en: {
    title: 'Last Asylum: Plague',
    duel: { name: 'Alliance Duel', text: 'The daily rankings of the Alliance Duel, week by week.' },
    squads: { name: 'Squad ranking', text: "The alliance's strongest squads, with their history." },
    plunder: { name: 'Plunder Watch', text: 'Plunder targets and where they are now, nearest first.' },
  },
  de: {
    title: 'Last Asylum: Plague',
    duel: { name: 'Allianz-Duell', text: 'Die täglichen Ranglisten des Allianz-Duells, Woche für Woche.' },
    squads: { name: 'Truppen-Rangliste', text: 'Die stärksten Truppen der Allianz, mit ihrem Verlauf.' },
    plunder: { name: 'Plünder-Wache', text: 'Plünderziele und wo sie jetzt sind, die nächsten zuerst.' },
  },
  ru: {
    title: 'Last Asylum: Plague',
    duel: { name: 'Дуэль альянсов', text: 'Ежедневные рейтинги Дуэли альянсов по неделям.' },
    squads: { name: 'Рейтинг отрядов', text: 'Сильнейшие отряды альянса и их история.' },
    plunder: { name: 'Охота за добычей', text: 'Цели для грабежа и где они сейчас, ближайшие первыми.' },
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

if (PLUNDER_URL) {
  const card = document.getElementById('plunder');
  card.href = PLUNDER_URL;
  card.hidden = false;
}

// The site's neutral entry page: one card to each page below it, and one to the Plunder Watch, a Cloudflare Worker with
// an address of its own (PLUNDER_URL: the card stays hidden while it is empty), and one to the Pumpkin Caravan & Visitor Finder, another
// Worker (CARAVAN_URL, the same), and one to the Arena Compare, a third Worker (ARENA_URL, the same); the Plunder Watch and the Arena Compare carry a lock, they ask for an access token. It knows nothing of the pages' contents
// and they know nothing of it (each page has a link back to this page in its header, "All tools"). The language is the browser's (English, German or Russian, else English); the texts of
// the page are here, none in index.html. The German name of the Alliance Duel is the game's own, the Russian one is not.
const PLUNDER_URL = 'https://last-asylum-plunder-watch.klingo.workers.dev';
const CARAVAN_URL = 'https://last-asylum-caravan-finder.klingo.workers.dev';
const ARENA_URL = 'https://last-asylum-arena-compare.klingo.workers.dev';

const TEXTS = {
  en: {
    title: 'Last Asylum: Plague',
    lock: 'Access token required',
    duel: { name: 'Alliance Duel', text: 'The daily rankings of the Alliance Duel, week by week.' },
    squads: { name: 'Squad ranking', text: "The alliance's strongest squads, with their history." },
    plunder: { name: 'Plunder Watch', text: 'Plunder targets and where they are now, nearest first.' },
    caravans: { name: 'Pumpkin Caravan & Visitor Finder', text: 'Pumpkin Caravans nobody has plundered yet, soonest first, and the visitors from other servers on our own server.' },
    arena: { name: 'Arena Compare', text: 'My arena teams and Raven against other players: skills, gear and Raven.' },
  },
  de: {
    title: 'Last Asylum: Plague',
    lock: 'Zugangs-Token erforderlich',
    duel: { name: 'Allianz-Duell', text: 'Die täglichen Ranglisten des Allianz-Duells, Woche für Woche.' },
    squads: { name: 'Truppen-Rangliste', text: 'Die stärksten Truppen der Allianz, mit ihrem Verlauf.' },
    plunder: { name: 'Plünder-Wache', text: 'Plünderziele und wo sie jetzt sind, die nächsten zuerst.' },
    caravans: { name: 'Kürbis-Karawanen- & Besucher-Finder', text: 'Ungeplünderte Kürbis-Karawanen, die nächsten zuerst, und die Besucher von anderen Servern auf unserem eigenen Server.' },
    arena: { name: 'Arena-Vergleich', text: 'Meine Arena-Teams und mein Rabe im Vergleich mit anderen Spielern: Skills, Ausrüstung und Rabe.' },
  },
  ru: {
    title: 'Last Asylum: Plague',
    lock: 'Требуется токен доступа',
    duel: { name: 'Дуэль альянсов', text: 'Ежедневные рейтинги Дуэли альянсов по неделям.' },
    squads: { name: 'Рейтинг отрядов', text: 'Сильнейшие отряды альянса и их история.' },
    plunder: { name: 'Охота за добычей', text: 'Цели для грабежа и где они сейчас, ближайшие первыми.' },
    caravans: { name: 'Поиск тыквенных караванов и гостей', text: 'Неограбленные тыквенные караваны, ближайшие первыми, и гости с других серверов на нашем сервере.' },
    arena: { name: 'Сравнение арены', text: 'Мои команды арены и ворон в сравнении с другими игроками: навыки, снаряжение и ворон.' },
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
document.querySelectorAll('[data-i18n-label]').forEach((node) => {
  node.title = node.ariaLabel = text[node.dataset.i18nLabel];
});

for (const [id, url] of [['plunder', PLUNDER_URL], ['caravans', CARAVAN_URL], ['arena', ARENA_URL]]) {
  if (!url) continue;
  const card = document.getElementById(id);
  card.href = url;
  card.hidden = false;
}

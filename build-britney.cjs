'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');

// Only reviewed assets may be deployed to the BRITNEY frontend.
const files = {
  "britney/BRITNEY_compact.pdf": "f9c56bcd0358e3f1fc99ca3c7780f9e06fe0a999",
  "britney/index.html": "71b6e4e6c72c315ff596b8cb07d646e03c955766",
  "britney/logo.png": "4d55b16b514e81e1f1a028db5fe4b4b2e75c4c8c",
  "britney/oswald.css": "57b928243ea25c36f8e8badf033dd0ab9560b6cb",
  "m/higgsfield-contest.jpg": "af471fc54ce5253a51c7f1ab76124e3b51a3fabf",
  "m/higgsfield-contest.mp4": "7fe7d07814813e8b695c260f1de558653764e03b",
  "m/showreel-2026.jpg": "1d8ecaf4e19086a52fe9e33b55ecf3168ca0b958",
  "m/showreel-2026.mp4": "dfcaffb9275844f318f3d5cefaadbdf52ef9a429",
  "privacy/index.html": "8be8a6a87474a215231d621a9d3d6b91001fc1d7",
  "terms/index.html": "574be02637063dfe4f9a6402fab61a995a1def06",
  "rekvizity/index.html": "6e461680085760ce5040635630bd9124e33213d9"
};
const dist = 'dist';
if (fs.existsSync(dist)) {
  if (!fs.lstatSync(dist).isDirectory() || fs.readdirSync(dist).length) {
    throw Error('Expected an empty output directory');
  }
} else {
  fs.mkdirSync(dist);
}
for (const [file, expected] of Object.entries(files)) {
  if (!fs.lstatSync(file).isFile()) throw Error(file);
  let b = fs.readFileSync(file);
  const id = createHash('sha1').update('blob ' + b.length + '\x00').update(b).digest('hex');
  if (id !== expected) throw Error('Review changed file ' + file);
  if (file.endsWith('.html') && !file.startsWith('britney/')) {
    b = b.toString()
      .replaceAll("href=\"/magic/\"","href=\"https://neuro-prod.ru/magic/\"")
      .replaceAll("href=\"/\"","href=\"https://neuro-prod.ru/\"")
      .replace(/Витрина размещена на GitHub Pages.*?документации GitHub<\/a>\./,"Витрина BRITNEY размещена в Timeweb Cloud в Москве. При загрузке страницы хостинг получает IP-адрес посетителя и технические данные соединения. Если вы перешли со старого адреса neuro-prod.ru/britney/, первоначальный запрос обрабатывает GitHub Pages, который сохраняет IP-адреса посетителей в целях безопасности.");
  }
  fs.mkdirSync(path.join(dist, path.dirname(file)), { recursive: true });
  fs.writeFileSync(path.join(dist, file), b);
}
fs.writeFileSync(path.join(dist, 'index.html'), "<!doctype html><html lang=\"ru\"><meta charset=\"utf-8\"><title>BRITNEY — NEUROPROD</title><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"referrer\" content=\"no-referrer\"><meta http-equiv=\"refresh\" content=\"0;url=/britney/\"><a href=\"/britney/\">Перейти на страницу курса BRITNEY</a></html>");

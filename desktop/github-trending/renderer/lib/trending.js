/** 解析 GitHub Trending 页面 HTML（渲染进程有 DOMParser） */
export function parseTrending(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const rows = Array.from(doc.querySelectorAll('article.Box-row'));

  return rows
    .map((row, index) => {
      const link = row.querySelector('h2 a');
      const href = link?.getAttribute('href') || '';
      const fullName = href.replace(/^\/+/, '').trim();
      if (!fullName.includes('/')) return null;

      const [owner, name] = fullName.split('/');
      const description = row.querySelector('p')?.textContent?.replace(/\s+/g, ' ').trim() || '';
      const language =
        row.querySelector('[itemprop="programmingLanguage"]')?.textContent?.trim() || '';
      const colorMatch = row
        .querySelector('.repo-language-color')
        ?.getAttribute('style')
        ?.match(/background-color:\s*([^;]+)/);

      const totalStars = toNumber(row.querySelector('a[href$="/stargazers"]')?.textContent);
      const forks = toNumber(row.querySelector('a[href$="/forks"]')?.textContent);
      const todayStars = toNumber(row.querySelector('.float-sm-right')?.textContent);

      return {
        rank: index + 1,
        fullName,
        owner,
        name,
        url: `https://github.com/${fullName}`,
        description,
        language,
        color: colorMatch ? colorMatch[1].trim() : '',
        totalStars,
        forks,
        todayStars
      };
    })
    .filter(Boolean);
}

function toNumber(text) {
  if (!text) return 0;
  const digits = String(text).replace(/[^\d]/g, '');
  return digits ? Number(digits) : 0;
}

// Rank a finished week's { uid: { name, wins, games } } map.
// Fewer games wins a tie. Names break whatever is left so the order is stable.

function rankPodium(bucket, places) {
  const n = Math.max(1, places || 3);
  return Object.entries(bucket || {})
    .map(([uid, p]) => ({
      uid,
      name: (p && p.name) || 'Player',
      wins: (p && p.wins) || 0,
      games: (p && p.games) || 0,
    }))
    .filter(p => p.wins > 0)
    .sort((a, b) => b.wins - a.wins || a.games - b.games || a.name.localeCompare(b.name))
    .slice(0, n)
    .map((p, i) => ({ ...p, place: i + 1 }));
}

module.exports = { rankPodium };

if (require.main === module) {
  const ranked = rankPodium({
    a: { name: 'Ada', wins: 1, games: 3 },
    b: { name: 'Bea', wins: 4, games: 4 },
    c: { name: 'Cal', wins: 4, games: 2 },
    d: { name: 'Dee', wins: 0, games: 9 },
  }, 3);
  const order = ranked.map(p => p.uid + ':' + p.place).join(',');
  if (order !== 'c:1,b:2,a:3') {
    console.error('podium rank failed:', order);
    process.exit(1);
  }
  if (rankPodium({}, 3).length !== 0) {
    console.error('empty podium should be empty');
    process.exit(1);
  }
  console.log('podium ok');
}

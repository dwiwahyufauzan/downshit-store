// Dimuat oleh bunfig.toml hanya saat `bun test`. Runner Bun tidak membaca vite.config.ts (tanpa mock `$app/env/private`,
// tanpa database MySQL sementara, dan ikut mengambil tes Playwright di e2e/), sehingga hasilnya menyesatkan.
console.error(
	[
		'',
		'`bun test` bukan cara menjalankan tes proyek ini (runner Bun mengabaikan konfigurasi Vitest).',
		'Gunakan:',
		'  npm run test:unit   # unit saja',
		'  npm test            # unit + komponen + integrasi (butuh MySQL menyala)',
		'(`bun run test:unit` juga benar, karena menjalankan skrip package.json.)',
		''
	].join('\n')
);
process.exit(1);

import type Hls from 'hls.js';

/**
 * Svelte Action untuk memutar video HLS (.m3u8) maupun format native (.mp4/.webm)
 * secara responsif, looping, muted, dan autoplay di semua browser modern & mobile.
 */
export function hlsVideo(node: HTMLVideoElement, src: string) {
	if (!src) return;
	node.muted = true;
	node.playsInline = true;
	node.controls = false;
	node.disablePictureInPicture = true;
	let hls: Hls | null = null;
	// penanda pemuatan hls.js yang masih berjalan: dibatalkan bila sumber berganti / node dilepas
	let loadId = 0;

	const play = () => {
		const p = node.play();
		if (p !== undefined) {
			p.catch(() => {});
		}
	};

	// Latar belakang tanpa kontrol: kalau browser menahan autoplay (mode hemat daya, tab baru
	// dibuka, dll.) putar lagi begitu siap, tab kembali terlihat, atau pada sentuhan pertama.
	const resume = () => {
		if (node.paused && !node.ended) play();
	};
	const onVisible = () => {
		if (!document.hidden) resume();
	};
	node.addEventListener('canplay', resume);
	node.addEventListener('pause', resume);
	document.addEventListener('visibilitychange', onVisible);
	window.addEventListener('pointerdown', resume, { once: true, passive: true });
	window.addEventListener('scroll', resume, { once: true, passive: true });

	// hls.js (±600 kB) dimuat hanya bila browser butuh: bukan HLS native dan sumbernya .m3u8
	const attach = async () => {
		const id = ++loadId;
		if (node.canPlayType('application/vnd.apple.mpegurl') || !src.includes('.m3u8')) {
			// Safari macOS & iOS native HLS, atau berkas biasa (.mp4/.webm)
			node.src = src;
			play();
			return;
		}
		const { default: HlsLib } = await import('hls.js');
		if (id !== loadId) return;
		if (!HlsLib.isSupported()) {
			node.src = src;
			play();
			return;
		}
		// Chrome, Firefox, Edge, Android HLS
		hls = new HlsLib({ enableWorker: true, lowLatencyMode: true });
		hls.loadSource(src);
		hls.attachMedia(node);
		hls.on(HlsLib.Events.MANIFEST_PARSED, play);
	};
	void attach();

	return {
		update(newSrc: string) {
			if (newSrc === src) return;
			src = newSrc;
			if (hls) {
				hls.destroy();
				hls = null;
			}
			void attach();
		},
		destroy() {
			loadId++;
			node.removeEventListener('canplay', resume);
			node.removeEventListener('pause', resume);
			document.removeEventListener('visibilitychange', onVisible);
			window.removeEventListener('pointerdown', resume);
			window.removeEventListener('scroll', resume);
			if (hls) {
				hls.destroy();
				hls = null;
			}
		}
	};
}

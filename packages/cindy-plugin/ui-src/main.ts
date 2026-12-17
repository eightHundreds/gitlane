import '@gitlane-ui/app.css';
import './cindy.css';

declare global {
	interface Window {
		__gitlaneBridgeReady?: Promise<void>;
	}
}

async function boot() {
	if (window.__gitlaneBridgeReady) await window.__gitlaneBridgeReady;
	document.documentElement.setAttribute('data-embed', 'cindy');
	const [{ mount }, { default: App }] = await Promise.all([
		import('svelte'),
		import('@gitlane-ui/App.svelte')
	]);
	mount(App, { target: document.body });
}

void boot();

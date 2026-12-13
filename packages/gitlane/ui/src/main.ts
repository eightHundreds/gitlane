import { mount } from 'svelte';
import App from './App.svelte';
import './app.css';
import { applyEmbedMode } from './lib/embed';

// `?embed=alma` flips the layout into Alma's narrow sidebar mode before the
// first paint; the same attribute is also set by the inline script in index.html.
applyEmbedMode();

mount(App, { target: document.body });

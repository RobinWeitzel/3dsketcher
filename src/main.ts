import './ui/styles.css';
import { App } from './app';

const root = document.getElementById('app')!;
const app = new App(root);
// Handy for debugging in the browser console.
(window as unknown as { sketcher: App }).sketcher = app;

import { createRoot } from 'react-dom/client';
import { Console } from './Console';
import { Display } from './Display';
import { SuppyOverlay } from './SuppyOverlay';
import './styles.css';

const m = location.pathname.match(/^\/display\/([a-f0-9]+)/);
const o = location.pathname.match(/^\/overlay\/suppy\/([a-f0-9]+)/);
createRoot(document.getElementById('root')!).render(o ? <SuppyOverlay token={o[1]} /> : m ? <Display token={m[1]} /> : <Console />);

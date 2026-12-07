import { createRoot } from 'react-dom/client';
import { Console } from './Console';
import { Display } from './Display';
import { SuppyOverlay } from './SuppyOverlay';
import { RosterOverlay } from './RosterOverlay';
import './styles.css';

const m = location.pathname.match(/^\/display\/([a-f0-9]+)/);
const o = location.pathname.match(/^\/overlay\/suppy\/([a-f0-9]+)/);
const w = location.pathname.match(/^\/overlay\/who\/([a-f0-9]+)/);
createRoot(document.getElementById('root')!).render(w ? <RosterOverlay token={w[1]} /> : o ? <SuppyOverlay token={o[1]} /> : m ? <Display token={m[1]} /> : <Console />);

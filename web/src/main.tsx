import { createRoot } from 'react-dom/client';
import { Console } from './Console';
import { Display } from './Display';
import './styles.css';

const m = location.pathname.match(/^\/display\/([a-f0-9]+)/);
createRoot(document.getElementById('root')!).render(m ? <Display token={m[1]} /> : <Console />);

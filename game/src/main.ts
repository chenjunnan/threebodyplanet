import './style.css';
import {start} from './app';

const root=document.querySelector<HTMLElement>('#app');
if(!root)throw Error('game root missing');
if(new URLSearchParams(location.search).get('mode')==='art-preview'){
  void import('./art/preview').then(({startArtPreview})=>startArtPreview(root));
}else void start(root);

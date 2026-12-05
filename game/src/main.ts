import './style.css';
import {start} from './app';

const root=document.querySelector<HTMLElement>('#app');
if(!root)throw Error('game root missing');
const params=new URLSearchParams(location.search);
if(params.get('mode')==='cloud-workshop'){
 void import('./clouds/workshop').then(({startWorkshop})=>startWorkshop(root));
}else if(params.get('mode')==='art-preview'){
  void import('./art/preview').then(({startArtPreview})=>startArtPreview(root));
 }else if(params.get('mode')==='save-management'){
  void import('./save-management').then(({manageSaves})=>manageSaves(root,params.get('run')??''));
}else void start(root);

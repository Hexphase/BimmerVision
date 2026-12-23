/* Car-hosted player: open the authenticated local library first. */
document.addEventListener('DOMContentLoaded',()=>{
 const account=window.BVGoogleDriveAccount;
 const manager=window.BVSourceManager,screen=document.getElementById('sourceScreen'),shell=document.querySelector('.app-shell');
 const error=document.getElementById('sourceError'),progress=document.getElementById('sourceProgress'),cancel=document.getElementById('cancelSourceWork'),back=document.getElementById('returnToRecordingsBtn');
 const code=document.getElementById('carCode');
 const usbDialog=document.getElementById('usbInstructions'),usbOpen=document.getElementById('openUsbBtn');
 document.getElementById('usbSecurePlayback').hidden=typeof VideoDecoder!=='undefined'||BVLocalPreview.available();
 const usbBackup=document.getElementById('usbBackupHandoff');
 function openUsbBackup(){if(!usbBackup.open)usbBackup.showModal();return true;}
 window.BVGoogleDriveBackupUI={open:openUsbBackup,openDrive:openUsbBackup,showActive:()=>false};
 const closeUsb=()=>{if(usbDialog?.open)usbDialog.close();};
 let work=null,epoch=0;
 const buttons=['openUsbBtn','connectCarBtn'].map(id=>document.getElementById(id));
 function message(text){progress.textContent=text||'';}
 function failure(reason){error.textContent=reason?.message||String(reason);error.hidden=false;}
 let scanTimer;
 const scanPanel=document.getElementById('usbScan'), scanCount=document.getElementById('usbScanCount');
 function closeScan(){clearTimeout(scanTimer);if(scanPanel.open)scanPanel.close();}
 function stopWork(){closeScan();epoch++;work?.abort();work=null;buttons.forEach(b=>b.disabled=false);cancel.hidden=true;message('');}
 function startWork(text){stopWork();work=new AbortController();buttons.forEach(b=>b.disabled=true);error.hidden=true;cancel.hidden=false;message(text);return {token:epoch,signal:work.signal};}
 function show(){closeUsb();stopWork();window.player?.pause();shell.hidden=true;shell.inert=true;screen.hidden=false;back.hidden=!manager.source;document.getElementById('openUsbBtn').focus();}
 function hide(){closeUsb();stopWork();screen.hidden=true;shell.hidden=false;shell.inert=false;const button=document.getElementById('changeSourceBtn'),menu=button.closest?.('details');(button.hidden?document.getElementById('recordingsPageTitle'):menu&&!menu.open?menu.querySelector('summary'):button).focus();}
 function updateSourceAccess(source){
  document.body.dataset.usbSource=String(source.kind==='usb');
  document.body.dataset.sourceReadonly=String(source.readOnly===true);
  document.body.dataset.sourceCanDelete=String(source.kind==='car'&&source.canDelete!==false);
  const notice=document.getElementById('sourceAccessNotice');notice.hidden=source.kind!=='usb';
  if(source.kind==='usb')notice.textContent=source.canLock?'USB lock changes are saved to the drive after you allow write access. Video files stay unchanged.':'USB recordings are open for viewing. Choose Lock or Unlock to allow changes to recording metadata.';
 }
 function chosen(source){
  if(source.kind==='usb' && source.recordingCount===0){
   source.close();stopWork();
   failure(source.warnings[0] || 'No complete recordings found. Choose the BimmerVision folder on your USB drive or a recording folder containing manifest.json and capture.bvr.');
   return;
  }
  work=null;manager.setSource(source);updateSourceAccess(source);closeUsb();if(window.BVDashboard?.sourceSelected(source)){back.hidden=false;stopWork();}else hide();source.indexing?.then(()=>{if(manager.source===source)window.dispatchEvent(new Event('bimmervision:library-updated'));}).catch(()=>{});}

 document.getElementById('connectGoogleDriveBtn').addEventListener('click',()=>{
  window.open('https://bimmervision.app/player.html#googleDriveConnection','_blank','noopener,noreferrer');
 });
 document.getElementById('changeSourceBtn').addEventListener('click',show);
 back.addEventListener('click',hide);
 cancel.addEventListener('click',stopWork);
 const pickerStatus=document.getElementById('usbPickerStatus');
 const fileHint='For one recording, select manifest.json and capture.bvr together in the same folder.';
 const nav=window.navigator;
 const ios=/iPhone|iPad|iPod/.test(nav?.userAgent)||(/Macintosh/.test(nav?.userAgent)&&nav.maxTouchPoints>1);
 const storageHint='iOS may need temporary storage for the selected folder. Keep the drive connected until the scan starts.';
 const rootHint='Select the drive’s root folder to find all recordings.';
 if(ios){
  document.getElementById('usbInstructionsText').textContent='In Files, open the USB drive and tap Open at its root. BimmerVision searches all recording folders inside it.';
 }
 const recovery=document.getElementById('usbRecovery');
 let pending=null,pollTimer;
 function endWait(){
  clearTimeout(pollTimer);
  pending=null;
  pickerStatus.removeAttribute?.('data-waiting');
  recovery.hidden=true;
 }
 function checkSelection(){
  if(!pending)return;
  clearTimeout(pollTimer);
  if(pending.field.files?.length||pending.directory())return pending.accept();
  if(!pending.warned&&Date.now()-pending.started>6000){
   pending.warned=true;
   pickerStatus.textContent=ios
    ? 'Waiting for iOS to finish preparing your selection. Keep the drive connected. If Files stopped responding, use Reset picker and try again.'
    : 'Files hasn’t returned a selection yet. You can wait, reset the picker, or drag a recording folder here from Files.';
  }
  pollTimer=setTimeout(checkSelection,500);
 }
 window.addEventListener('focus',checkSelection);
 function readSelection(files,isFolder){
  endWait();
  if(!files.length){pickerStatus.textContent='No files returned. '+fileHint;return;}
  if(!isFolder&&!['manifest.json','capture.bvr'].every(name=>files.some(file=>file.name===name))){
   pickerStatus.textContent='Missing recording files. '+fileHint;
   return;
  }
  return scanFiles(files);
 }
 function bindPicker(field,isFolder){
  let accepted=false;
  const current=()=>document.getElementById(field.id)===field;
  function directory(){
   const entries=field.webkitEntries;
   return isFolder&&entries?.length===1&&entries[0].isDirectory?entries[0]:null;
  }
  function accept(){
   if(accepted||!current()||(pending&&pending.field!==field))return;
   accepted=true;
   if(!field.files.length&&directory()){
    endWait();
    return scanFiles([],directory());
   }
   return readSelection(Array.from(field.files),isFolder);
  }
  field.addEventListener('click',()=>{
   endWait();
   accepted=false;
   field.value='';
   pending={field,accept,directory,started:Date.now()};
   pickerStatus.textContent='Waiting for Files to return your selection…';
   pickerStatus.setAttribute?.('data-waiting','');
   recovery.hidden=false;
   pollTimer=setTimeout(checkSelection,500);
  });
  field.addEventListener('cancel',()=>{
   if(!current()||accepted||(pending&&pending.field!==field))return;
   if(field.files.length||directory())return accept();
   endWait();
   pickerStatus.textContent='Selection cancelled. You can select the root folder again.';
  });
  field.addEventListener('input',()=>{if(field.files.length||directory())return accept();});
  field.addEventListener('change',()=>{
   if(pending?.field===field&&!field.files.length&&!directory()){
    pickerStatus.textContent='Files returned no recordings. Wait for the drive, reset the picker or drag the folder here.';
    pending.warned=true;
    return;
   }
   return accept();
  });
 }
 function resetPickers(){
  endWait();
  for(const id of ['usbFolderInput','usbFilesInput']){
   const field=document.getElementById(id);
   const next=field.cloneNode(false);
   field.replaceWith(next);
   bindPicker(next,id==='usbFolderInput');
  }
 }
 bindPicker(document.getElementById('usbFolderInput'),true);
 bindPicker(document.getElementById('usbFilesInput'),false);
 // Keep this synchronous so the native picker uses the original user gesture.
 // A stalled input must never own the next request or submit its result later.
 document.getElementById('usbFolderChoice').addEventListener('click',()=>{
  resetPickers();
  document.getElementById('usbFolderInput').click();
 });
 document.getElementById('usbReset').addEventListener('click',()=>{
  resetPickers();
  pickerStatus.textContent='Picker reset. '+rootHint;
 });
 usbDialog.addEventListener('close',resetPickers);
 usbDialog.addEventListener('dragover',event=>event.preventDefault());
 usbDialog.addEventListener('drop',event=>{
  event.preventDefault();
  const data=event.dataTransfer;
  const folders=Array.from(data.items||[],item=>item.webkitGetAsEntry?.()).filter(entry=>entry?.isDirectory);
  resetPickers();
  if(folders.length>1){pickerStatus.textContent='Drop one BimmerVision folder at a time.';return;}
  if(folders.length)return scanFiles([],folders[0]);
  return readSelection(Array.from(data.files),false);
 });
 function cancelScan(){stopWork();usbOpen.focus();}
 scanPanel.addEventListener('cancel',event=>{event.preventDefault();cancelScan();});
 document.getElementById('cancelUsbScan').addEventListener('click',cancelScan);
 usbOpen.addEventListener('click',()=>{
  document.getElementById('resumeUsb').hidden=manager.source?.kind!=='usb';
  pickerStatus.textContent=ios?storageHint:rootHint;
  usbDialog.showModal();
 });
 document.getElementById('closeUsbInstructionsBtn').addEventListener('click',closeUsb);
 usbDialog.addEventListener('click',event=>{const r=usbDialog.getBoundingClientRect();if(event.target===usbDialog&&(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom))closeUsb();});
 async function scanFiles(files,directory){
  closeUsb();
  const job=startWork('Opening USB recordings…');
  scanCount.textContent=directory?'Looking for recordings…':'Checking '+files.length.toLocaleString()+' files…';
  function watchDrive(){
   clearTimeout(scanTimer);
   scanTimer=setTimeout(()=>{
    if(job.token===epoch)retry('The drive stopped responding.');
   },60000);
  }
  const onProgress=({phase,completed,total,found})=>{
   if(job.token!==epoch||phase==='route')return;
   watchDrive();
   scanCount.textContent=total==null?'Looking for recordings…':phase==='catalog'
    ? 'Checked '+completed+' of '+total+' folders · '+found+' found'
    : 'Checked '+completed+' of '+total+' files';
  };
  function retry(reason){
   stopWork();
   pickerStatus.textContent=reason.replace(/\.?$/,'.')+' Check the drive connection and select the root folder again.';
   if(!usbDialog.open)usbDialog.showModal();
  }
  try{
   scanPanel.showModal();
   watchDrive();
   const options={signal:job.signal,onProgress};
   const source=await (directory?BVLocalSource.fromDroppedFolder(directory,options):BVLocalSource.fromFiles(files,options));
   if(job.token!==epoch){source.close();return;}
   if(source.recordingCount===0){
    source.close();
    retry(source.warnings[0]?.replace(/^[^:]+: /,'')||'No complete recordings found.');
    return;
   }
   closeScan();
   chosen(source);
  }catch(e){if(job.token===epoch)retry(e.message||'Unable to read this drive.');}
 }
 async function openCar(automatic=false){
  const job=startWork('Opening car recordings…');
  try {
   const source=await BVCarSource.connect({pairingCode:code.value.trim(),signal:job.signal});
   if(job.token!==epoch){source.close();return;}
   code.value='';
   chosen(source);
   // Per connection, including an authenticated reload. Do not repeat on
   // catalog refresh, navigation, USB imports or native-app sessions.
   const notice=document.getElementById('recordingCpuNotice');
   if(!source.nativeApp&&notice&&!notice.open){
    if(typeof notice.showModal==='function')notice.showModal();
    else window.alert(notice.querySelector('p').textContent);
   }
  } catch(e){
   if(job.token!==epoch)return;
   stopWork();
   window.BVDashboard.showCarPairing();
   if(!automatic || new URLSearchParams(location.search).has('code') || e.name!=='PairingRequired')failure(e);
  }
 }
 document.getElementById('carConnectForm').addEventListener('submit',event=>{event.preventDefault();openCar();});
 window.addEventListener('pagehide',event=>{stopWork();if(!event.persisted){manager.source?.close();account.clear();}});
 if(!location.hash || location.hash==='#home' || new URLSearchParams(location.search).has('code'))openCar(true);
});

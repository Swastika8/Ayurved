const openDB=()=>new Promise((resolve,reject)=>{const request=indexedDB.open('swasthyam-photos',1);request.onupgradeneeded=()=>request.result.createObjectStore('photos');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
export async function photoBlob(id,blob){
  const db=await openDB();try{return await new Promise((resolve,reject)=>{const tx=db.transaction('photos',blob?'readwrite':'readonly');const req=blob?tx.objectStore('photos').put(blob,id):tx.objectStore('photos').get(id);let result;req.onsuccess=()=>result=req.result;tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('Photo storage failed.'));});}finally{db.close();}
}
export async function compressPhoto(file){
  if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw new Error('Choose a JPEG, PNG or WebP photo.');
  if(file.size>20*1024*1024)throw new Error('Please choose a photo smaller than 20 MB.');
  let bitmap;
  try{bitmap=await createImageBitmap(file);}catch{
    const url=URL.createObjectURL(file);try{const img=new Image();img.src=url;await img.decode();bitmap={width:img.naturalWidth,height:img.naturalHeight,image:img,close(){}};}finally{URL.revokeObjectURL(url);}
  }
  const scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height));
  const canvas=document.createElement('canvas');canvas.width=Math.round(bitmap.width*scale);canvas.height=Math.round(bitmap.height*scale);canvas.getContext('2d').drawImage(bitmap.image||bitmap,0,0,canvas.width,canvas.height);bitmap.close();
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',.8));if(!blob)throw new Error('Could not prepare this image.');return blob;
}

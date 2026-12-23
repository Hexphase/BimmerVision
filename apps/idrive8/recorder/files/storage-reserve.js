'use strict';
// Decimal GB, as in the original 5 GB retention policy. Keep the existing
// no-auto-delete behavior on volumes no larger than the original reserve.
var FLOOR=5000000000,CAP=16000000000;
function target(total){
 if(!Number.isSafeInteger(total)||total<=FLOOR)return 0;
 return Math.min(CAP,Math.max(FLOOR,Math.ceil(total/10)));
}
function needed(space){
 var limit=space&&target(space.total);
 return !!limit&&Number.isSafeInteger(space.free)&&space.free>=0&&space.free<=limit;
}
function canTrim(space,sinceUs,writing,busy){
 if(!needed(space))return false;
 // Below one segment of headroom, avoiding ENOSPC takes precedence.
 if(space.free<=512*1024*1024)return true;
 if(busy)return false;
 return space.free<=FLOOR||(writing&&sinceUs>=30000000);
}
module.exports={target:target,needed:needed,canTrim:canTrim};

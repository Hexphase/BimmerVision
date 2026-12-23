// The BMW serves HTTP. When WebCodecs is unavailable, repackage the recorded
// H.264 without transcoding it or sending the clip to another device.
const BVLocalPreview = {
  available() {
    return typeof HTMLVideoElement.prototype.requestVideoFrameCallback === 'function' &&
      !!document.createElement('video').canPlayType('video/mp4; codecs="avc1.42401f"');
  },
  mux(assembler, duration) {
    if (!this.available()) throw Error('Use a current browser with H.264 playback or open the HTTPS player.');
    const config = RtpH264Assembler.makeAvcC(assembler.sps,assembler.pps);
    const units = assembler.accessUnits.filter(u=>!u.damaged && u.avcc?.length);
    if (!config || !units.length || !units[0].isKeyFrame) throw Error('No usable starting frame in this recording.');
    const target = new Mp4Muxer.ArrayBufferTarget();
    const muxer = new Mp4Muxer.Muxer({target,video:{codec:'avc',width:1280,height:480},fastStart:'in-memory'});
    const times = [0];
    for (let i=1;i<units.length;i++) times.push(Math.max(times[i-1]+0.001, units[i].time));
    units.forEach((unit,i)=>{
      const start = Math.round(times[i]*1e6);
      const end = Math.round((times[i+1] ?? Math.max(duration,times[i]+1/30))*1e6);
      muxer.addVideoChunkRaw(unit.avcc,unit.isKeyFrame?'key':'delta',start,end-start,
        i ? undefined : {decoderConfig:{description:config}});
    });
    muxer.finalize();
    const blob = new Blob([target.buffer], {type:'video/mp4'});
    // Retain the original access unit indices, including gaps. Camera phase
    // must follow the recording even if the browser skips a displayed frame.
    for (const unit of units) unit.avcc = null;
    return {
      times, blob,
      indexAt(time) {
        let lo=0,hi=times.length-1;
        while(lo<hi) {
          const mid=Math.ceil((lo+hi)/2);
          if(times[mid]<=time+0.00002)lo=mid;
          else hi=mid-1;
        }
        return lo;
      },
      capture(player,time) {
        const unit=units[this.indexAt(time)];
        const canvas=player._nativePairs[unit.phase];
        const video=player._nativeVideo;
        for (const [index,frame] of player.decodedFrames) {
          if(frame===canvas)player.decodedFrames.delete(index);
        }
        canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
        player.decodedFrames.set(unit.index,canvas);
      }
    };
  }
};

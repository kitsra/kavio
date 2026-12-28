import React from 'react';
import {AbsoluteFill, Composition, Img, Sequence, registerRoot, useCurrentFrame, useVideoConfig} from 'remotion';
import {TransitionSeries, linearTiming} from '@remotion/transitions';
import {fade} from '@remotion/transitions/fade';
import {slide} from '@remotion/transitions/slide';
import {wipe} from '@remotion/transitions/wipe';
import {flip} from '@remotion/transitions/flip';
import {clockWipe} from '@remotion/transitions/clock-wipe';
import {iris} from '@remotion/transitions/iris';
import {bookFlip} from '@remotion/transitions/book-flip';
import {zoomBlur} from '@remotion/transitions/zoom-blur';
import {dreamyZoom} from '@remotion/transitions/dreamy-zoom';
import {pushCut} from '@remotion/transitions/push-cut';
import {zoomInOut} from '@remotion/transitions/zoom-in-out';
import {none} from '@remotion/transitions/none';

const makePresentation = (type, width, height) => ({
  crossfade: () => fade({shouldFadeOutExitingScene:true}), push: () => slide({direction:'from-left'}),
  wipe: () => wipe({direction:'from-left'}), flip: () => flip({direction:'from-left',perspective:1200}),
  clockWipe: () => clockWipe({width,height}), iris: () => iris({width,height}),
  bookFlip: () => bookFlip({}), zoomBlur: () => zoomBlur({}), dreamyZoom: () => dreamyZoom({}),
  pushCut: () => pushCut({cutProgress:0.5}), zoomInOut: () => zoomInOut({}), none: () => none()
})[type]();

function Showcase({types, images, segment, overlap}) {
  const frame=useCurrentFrame();
  const {width,height}=useVideoConfig();
  const index=Math.floor(frame/segment);
  const type=types[index];
  return <AbsoluteFill style={{backgroundColor:'#102030'}}>
    <Sequence from={index*segment} durationInFrames={segment}>
      <TransitionSeries>
        <TransitionSeries.Sequence durationInFrames={(segment+overlap)/2}>
          <Img src={images.a} style={{width:'100%',height:'100%',objectFit:'fill'}} />
        </TransitionSeries.Sequence>
        <TransitionSeries.Transition presentation={makePresentation(type,width,height)} timing={linearTiming({durationInFrames:overlap})}/>
        <TransitionSeries.Sequence durationInFrames={(segment+overlap)/2}>
          <Img src={images.b} style={{width:'100%',height:'100%',objectFit:'fill'}} />
        </TransitionSeries.Sequence>
      </TransitionSeries>
    </Sequence>
  </AbsoluteFill>;
}

registerRoot(() => <Composition id="Transitions" component={Showcase}
  width={192} height={128} fps={24} durationInFrames={48}
  defaultProps={{types:['crossfade'],images:{a:'',b:''},segment:48,overlap:24}}
  calculateMetadata={({props}) => ({width:props.width,height:props.height,fps:props.fps,durationInFrames:props.types.length*props.segment})}
/>);

import React from 'react';
import { Composition, registerRoot } from 'remotion';
import {
  calculateV2Metadata,
  COMPOSITION_V2_ARCH,
  COMPOSITION_V2_INSTALL,
  defaultV2Props,
  V2ArchitectureStill,
  V2Movie,
} from './V2Video.js';

registerRoot(() => (
  <>
    <Composition
      id={COMPOSITION_V2_INSTALL}
      component={V2Movie}
      width={1920}
      height={1080}
      fps={30}
      durationInFrames={5220}
      defaultProps={defaultV2Props}
      calculateMetadata={calculateV2Metadata}
    />
    <Composition
      id={COMPOSITION_V2_ARCH}
      component={V2ArchitectureStill}
      width={1920}
      height={1080}
      fps={30}
      durationInFrames={1}
    />
  </>
));

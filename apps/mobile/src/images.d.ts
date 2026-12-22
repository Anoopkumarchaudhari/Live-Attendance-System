/**
 * An image file imported into the app (`import mark from '.../logo.png'`): Metro turns it
 * into an asset reference that <Image source> takes.
 */
declare module '*.png' {
  import type { ImageSourcePropType } from 'react-native';
  const source: ImageSourcePropType;
  export default source;
}

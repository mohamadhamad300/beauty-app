declare module 'react-native-image-picker' {
  export interface ImageLibraryOptions {
    mediaType?: 'photo' | 'video' | 'mixed';
    selectionLimit?: number;
    quality?: number;
    includeBase64?: boolean;
    maxWidth?: number;
    maxHeight?: number;
  }

  export interface Asset {
    uri?: string;
    fileName?: string;
    type?: string;
    fileSize?: number;
    width?: number;
    height?: number;
    duration?: number;
  }

  export interface ImagePickerResponse {
    didCancel?: boolean;
    errorCode?: string;
    errorMessage?: string;
    assets?: Asset[];
  }

  export function launchImageLibrary(
    options: ImageLibraryOptions,
  ): Promise<ImagePickerResponse>;
  export function launchCamera(
    options: ImageLibraryOptions,
  ): Promise<ImagePickerResponse>;
}

import { isTauriEnvironment, storageService } from './storageService.ts';

export function showProductPhotos(scope: Element, onBrokenPhoto?: (productId: string) => void): void {
  scope.querySelectorAll<HTMLImageElement>('img[data-img-pid]').forEach((img) => {
    const showImage = () => img.classList.add('is-loaded');
    const keepPreset = () => {
      const productId = img.dataset.imgPid;
      if (productId) onBrokenPhoto?.(productId);
      img.remove();
    };

    if (img.complete) {
      if (img.naturalWidth > 0) showImage();
      else keepPreset();
    } else {
      img.addEventListener('load', showImage, { once: true });
      img.addEventListener('error', keepPreset, { once: true });
    }
  });
}

class ImageService {
  /**
   * Ensure <dataDir>/images directory exists
   */
  public async ensureImagesFolder(): Promise<void> {
    if (!isTauriEnvironment()) return;
    try {
      const { exists, mkdir } = await import('@tauri-apps/plugin-fs');
      const { join } = await import('@tauri-apps/api/path');

      const dataDir = storageService.getDataFolderPath();
      const imagesDir = await join(dataDir, 'images');
      if (!(await exists(imagesDir))) {
        await mkdir(imagesDir, { recursive: true });
      }
    } catch (err) {
      console.warn('Could not ensure images directory:', err);
    }
  }

  /**
   * Optimize and resize an image File to a crisp, lightweight Data URL (max 600px).
   * Ensures instant offline rendering without file-path or asset-protocol permission problems.
   */
  public async optimizeAndConvertFile(file: File, maxDim = 600): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const dataUrl = e.target?.result as string;
        if (!dataUrl) {
          return reject(new Error('Không thể đọc dữ liệu hình ảnh.'));
        }

        const img = new Image();
        img.onload = () => {
          let width = img.width;
          let height = img.height;

          if (width > maxDim || height > maxDim) {
            if (width > height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            return resolve(dataUrl);
          }

          ctx.drawImage(img, 0, 0, width, height);
          const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
          const quality = mime === 'image/jpeg' ? 0.88 : undefined;
          resolve(canvas.toDataURL(mime, quality));
        };
        img.onerror = () => reject(new Error('Ảnh không hợp lệ hoặc bị lỗi định dạng.'));
        img.src = dataUrl;
      };
      reader.onerror = () => reject(new Error('Lỗi khi đọc file ảnh từ máy tính.'));
      reader.readAsDataURL(file);
    });
  }

  /**
   * Pick an image via native file dialog and copy it into <dataDir>/images/
   * Returns relative path, e.g. "images/prod_1690000000.png"
   */
  public async pickAndSaveProductImage(): Promise<string | null> {
    if (!isTauriEnvironment()) {
      return null;
    }

    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const { copyFile } = await import('@tauri-apps/plugin-fs');
      const { join } = await import('@tauri-apps/api/path');

      const selected = await open({
        multiple: false,
        filters: [
          {
            name: 'Hình ảnh (PNG, JPG, WEBP)',
            extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg'],
          },
        ],
        title: 'Chọn ảnh sản phẩm từ máy tính',
      });

      if (!selected || typeof selected !== 'string') {
        return null;
      }

      await this.ensureImagesFolder();

      // Extract extension
      const extMatch = selected.match(/\.([a-zA-Z0-9]+)$/);
      const ext = extMatch ? extMatch[1].toLowerCase() : 'png';
      const safeFilename = `prod_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`;

      const dataDir = storageService.getDataFolderPath();
      const targetPath = await join(dataDir, 'images', safeFilename);

      await copyFile(selected, targetPath);

      return `images/${safeFilename}`;
    } catch (err) {
      console.error('Lỗi khi sao chép ảnh sản phẩm:', err);
      throw new Error(`Không thể lưu ảnh sản phẩm: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Resolve an image reference to a displayable URL:
   * - If relative ("images/foo.png"): resolves to Tauri asset URL using convertFileSrc.
   * - If data URL / http: returns as-is.
   * - If unavailable: leaves the caller's selected preset visible.
   */
  public async resolveImageUrl(imageRef?: string): Promise<string | undefined> {
    if (!imageRef || !imageRef.trim()) {
      return undefined;
    }

    const ref = imageRef.trim();

    if (ref.startsWith('data:image') || ref.startsWith('http://') || ref.startsWith('https://')) {
      return ref;
    }

    if (isTauriEnvironment() && (ref.startsWith('images/') || ref.startsWith('images\\'))) {
      try {
        const { join } = await import('@tauri-apps/api/path');
        const { convertFileSrc } = await import('@tauri-apps/api/core');

        const dataDir = storageService.getDataFolderPath();
        const fullPath = await join(dataDir, ref);
        return convertFileSrc(fullPath);
      } catch (err) {
        console.warn('Could not convert image path to asset URL:', err);
        return undefined;
      }
    }

    return undefined;
  }
}

export const imageService = new ImageService();


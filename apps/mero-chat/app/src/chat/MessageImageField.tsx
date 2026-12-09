import { useEffect, useState } from "react";
import { styled } from "styled-components";
import type { FileObject } from "../types/Common";
import { downloadBlob } from "../api/meroJsClient";
import { PhotoProvider, PhotoView } from "react-photo-view";
import ShareControls from "./ShareControls";

const LOAD_TIMEOUT_MS = 20_000; // a stalled download shows a retry instead of "Loading…" forever

const Column = styled.div`
  display: inline-flex;
  flex-direction: column;
  align-items: flex-start;
  max-width: 220px;
  margin: 4px 8px 4px 0;
`;

const ImageWrapper = styled.div<{ $size: number }>`
  position: relative;
  display: inline-flex;
  border-radius: 10px;
  overflow: hidden;
  width: ${({ $size }) => $size}px;
  height: ${({ $size }) => $size}px;
  background-color: var(--glass-surface-solid);
  border: 1px solid var(--glass-line);
  cursor: pointer;
`;

const StyledImg = styled.img`
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
`;

const Placeholder = styled.div`
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
  justify-content: center;
  width: 120px;
  height: 120px;
  border-radius: 10px;
  background-color: var(--glass-sunken);
  color: var(--glass-muted);
  font-size: 12px;
`;

interface MessageImageFieldProps {
  file: FileObject;
  previewUrl?: string;
  isInput: boolean;
  onRemove?: () => void;
  contextId?: string;
  containerSize: number;
}

const HoverContainer = styled.div`
  position: absolute;
  top: 4px;
  right: 4px;
  background-color: var(--chat-scrim);
  border-radius: 8px;
  padding: 4px;
`;

const HoverContainerRemove = styled.div`
  position: absolute;
  top: 1px;
  right: 1px;
  background-color: var(--chat-scrim);
  border-radius: 8px;
  padding: 1px;
`;

const IconButton = styled.button`
  border: none;
  background: none;
  cursor: pointer;
  font-size: 12px;
  padding: 0;
  line-height: 1;
`;

const RetryButton = styled(IconButton)`
  color: var(--glass-accent);
  font-size: 12px;
`;

const DownloadButton = styled(IconButton)`
  color: var(--glass-accent);
  font-size: 16px;
  padding: 0 3px;
`;

const RemoveButton = styled(IconButton)`
  color: var(--glass-bad-ink);
  font-size: 16px;
  padding: 0 3px;
`;

function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error("timed out"));
    }, ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export default function MessageImageField({
  file,
  previewUrl,
  isInput,
  onRemove,
  contextId,
  containerSize,
}: MessageImageFieldProps) {
  const [imageSrc, setImageSrc] = useState<string | undefined>(previewUrl);
  const [isLoading, setIsLoading] = useState(!previewUrl);
  const [hasError, setHasError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [isHovering, setIsHovering] = useState(false);
  const [blockHovering, setBlockHovering] = useState(false);

  useEffect(() => {
    const handleResize = () => {
      const { innerWidth: width } = window;
      if (width < 1024) {
        setIsHovering(true);
        setBlockHovering(true);
      } else {
        setIsHovering(false);
      }
    };
    handleResize();
  }, []);

  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    const abort = new AbortController();

    if (!previewUrl && contextId && file.blobId) {
      setIsLoading(true);
      setHasError(false);

      withTimeout(downloadBlob(file.blobId, contextId, abort.signal), LOAD_TIMEOUT_MS, () => abort.abort())
        .then((blob) => {
          if (cancelled) return;
          if (!blob) {
            setHasError(true);
            return;
          }
          objectUrl = URL.createObjectURL(blob);
          setImageSrc(objectUrl);
        })
        .catch(() => {
          if (!cancelled) setHasError(true);
        })
        .finally(() => {
          if (!cancelled) setIsLoading(false);
        });
    } else if (!previewUrl) {
      setIsLoading(false);
      if (!contextId) {
        setHasError(true);
      }
    }

    return () => {
      cancelled = true;
      abort.abort();
      if (!previewUrl && objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [previewUrl, contextId, file.blobId, attempt]);

  const handleDownload = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!contextId || !file.blobId) {
      return;
    }

    try {
      const blob = await downloadBlob(file.blobId, contextId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.name || "image";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      console.error("MessageImageField", "Failed to download image", error);
    }
  };

  if (hasError) {
    return (
      <Placeholder>
        Failed to load image
        <RetryButton type="button" onClick={() => setAttempt((n) => n + 1)}>
          Retry
        </RetryButton>
      </Placeholder>
    );
  }

  if (isLoading && !imageSrc) {
    return <Placeholder>Loading…</Placeholder>;
  }

  if (!imageSrc) {
    return null;
  }

  return (
    <Column>
      <PhotoProvider>
        <ImageWrapper
          $size={containerSize}
          onMouseEnter={() => {
            if (!blockHovering) {
              setIsHovering(true);
            }
          }}
          onMouseLeave={() => {
            if (!blockHovering) {
              setIsHovering(false);
            }
          }}
        >
          <PhotoView src={imageSrc}>
            <div>
              <StyledImg src={imageSrc} alt={file.name || "attachment"} />
              {!isInput && isHovering && (
                <HoverContainer>
                  <DownloadButton
                    aria-label="Download attachment"
                    onClick={handleDownload}
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                    >
                      <path
                        d="M12 4v10m0 0 4-4m-4 4-4-4"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <path
                        d="M5 18h14"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </DownloadButton>
                </HoverContainer>
              )}
              {isInput && isHovering && (
                <HoverContainerRemove>
                  <RemoveButton
                    aria-label="Remove attachment"
                    onClick={onRemove}
                  >
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                    >
                      <path
                        d="M6 18L18 6M6 6l12 12"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </RemoveButton>
                </HoverContainerRemove>
              )}
            </div>
          </PhotoView>
        </ImageWrapper>
      </PhotoProvider>
      {!isInput && contextId && file.blobId && (
        <ShareControls blobId={file.blobId} contextId={contextId} compact />
      )}
    </Column>
  );
}

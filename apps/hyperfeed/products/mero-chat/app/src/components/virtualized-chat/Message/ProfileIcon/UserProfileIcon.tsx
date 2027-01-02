import React, { useEffect, useState } from "react";
import styled from "styled-components";
import { DEFAULT_AVATAR } from "../../../../utils/servedByNode";

const ProfileIconContainer = styled.div<{ $height: string; $width: string }>`
  position: relative;
  display: flex;
  justify-content: center;
  align-items: center;
  ${({ $width }: { $width: string }) => $width && `width: ${$width};`}
  ${({ $height }: { $height: string }) => $height && `height: ${$height};`}
`;

const ActiveStatusCricle = styled.div<{ $active: boolean }>`
  position: absolute;
  bottom: -2px;
  right: -2px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  ${({ $active }: { $active: boolean }) =>
    $active
      ? "background-color: var(--glass-good-ink);"
      : "background-color: var(--glass-line-strong);"}
  border: 1px solid var(--glass-line);
`;

interface UserProfileIconProps {
  accountId: string;
  showStatus: boolean;
  width: string;
  height: string;
  active: boolean;
  getIconFromCache: (accountId: string) => Promise<string | null>;
}

const UserProfileIcon: React.FC<UserProfileIconProps> = ({
  accountId,
  showStatus = true,
  width = "24px",
  height = "24px",
  active = false,
  getIconFromCache,
}) => {
  const [imageUrl, setImageUrl] = useState(DEFAULT_AVATAR);

  useEffect(() => {
    const setImage = async () => {
      const image = await getIconFromCache(accountId);
      if (image) {
        setImageUrl(image);
      }
    };
    setImage();
  }, []);

  return (
    <ProfileIconContainer $width={width} $height={height}>
      <img
        src={imageUrl}
        alt={`profile-icon-${accountId}`}
        className="rounded-circle"
        style={{ width: width, height: height, objectFit: "cover" }}
      />
      {showStatus && <ActiveStatusCricle $active={active} />}
    </ProfileIconContainer>
  );
};

export default UserProfileIcon;

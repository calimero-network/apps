import { appLook } from "../apps";

export const appName = (key: string) => appLook(key).name;

export function Badge({ app, size = "md" }: { app: string; size?: "sm" | "md" }) {
  const look = appLook(app);
  if (look.icon) {
    return (
      <span className={`badge badge-${size} badge-icon`} aria-hidden="true">
        <img src={look.icon} alt="" loading="lazy" />
      </span>
    );
  }
  return (
    <span className={`badge badge-${size}`} style={{ background: look.color }} aria-hidden="true">
      {look.letters}
    </span>
  );
}

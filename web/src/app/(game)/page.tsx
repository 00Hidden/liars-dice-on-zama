import StartCard from "./StartCard";
import styles from "./start.module.css";

// Landing page (owner design 2026-12-15, variant B): the card room with the door closed and a
// playing card to sign in on. After the Privy login the intro clip plays (the guest walks in and
// shakes hands), then /play opens on the clip's last frame, blurred, with the opponent choice.
export default function Home() {
  return (
    <main className={styles.main}>
      <div
        className={styles.room}
        role="img"
        aria-label="A card room with a closed door and an empty green table"
      />
      <StartCard />
    </main>
  );
}

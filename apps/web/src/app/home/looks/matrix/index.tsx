"use client";

import { JetBrains_Mono, Share_Tech_Mono } from "next/font/google";
import type { LookProps } from "../../look-props";
import { SignalLook, type SignalSkin } from "../signal/signal-look";
import { Rain } from "./rain";
import styles from "./matrix.module.css";

const head = Share_Tech_Mono({ subsets: ["latin"], weight: "400", variable: "--matrix-head", display: "swap" });
const body = JetBrains_Mono({ subsets: ["latin"], weight: ["400", "500", "700"], display: "swap" });

const SKIN: SignalSkin = {
  id: "matrix",
  rootClass: styles.root ?? "",
  fontClass: `${head.variable} ${body.className}`,
  backdrop: <Rain className={styles.rain} />,
  kicker: "Wake up",
  mark: ">",
};

export default function MatrixLook(props: LookProps) {
  return <SignalLook {...props} skin={SKIN} />;
}

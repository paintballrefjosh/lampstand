"use client";

import { Outfit, Tilt_Neon } from "next/font/google";
import type { LookProps } from "../../look-props";
import { SignalLook, type SignalSkin } from "../signal/signal-look";
import styles from "./neon.module.css";

const head = Tilt_Neon({ subsets: ["latin"], variable: "--neon-head", display: "swap" });
const body = Outfit({ subsets: ["latin"], weight: ["400", "500", "600", "700"], display: "swap" });

const SKIN: SignalSkin = {
  id: "neon",
  rootClass: styles.root ?? "",
  fontClass: `${head.variable} ${body.className}`,
  kicker: "Open",
  mark: "",
};

export default function NeonLook(props: LookProps) {
  return <SignalLook {...props} skin={SKIN} />;
}

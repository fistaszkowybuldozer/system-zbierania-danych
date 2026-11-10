import React, { useEffect, useRef, useState } from "react";
import { TextInput, type TextInputProps } from "react-native";
import { parseNumberText, type FieldValue } from "@workspace/api-client-react/forms";

type Props = Omit<TextInputProps, "value" | "onChangeText"> & {
  value: FieldValue;
  onChangeValue: (value: FieldValue) => void;
};
const display = (value: FieldValue) => typeof value === "string" || typeof value === "number" ? String(value) : "";

export function NumericFormInput({ value, onChangeValue, ...props }: Props) {
  const [text, setText] = useState(() => display(value));
  const lastEmitted = useRef(value);
  useEffect(() => {
    if (Object.is(value, lastEmitted.current)) return;
    lastEmitted.current = value;
    setText(display(value));
  }, [value]);
  return <TextInput {...props} value={text} keyboardType="numbers-and-punctuation" onChangeText={(raw) => {
    setText(raw);
    lastEmitted.current = parseNumberText(raw);
    onChangeValue(lastEmitted.current);
  }} />;
}

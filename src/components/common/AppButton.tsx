import { Pressable, PressableProps, Text, ViewStyle } from 'react-native';

type AppButtonProps = PressableProps & {
  title: string;
  variant?: 'primary' | 'secondary';
};

export function AppButton({
  title,
  variant = 'primary',
  style,
  ...rest
}: AppButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      className={`py-3.5 px-4 rounded-[28px] items-center justify-center ${
        variant === 'primary'
          ? 'bg-primary'
          : 'bg-transparent border border-border'
      }`}
      style={({ pressed }) => [pressed && { opacity: 0.85 }, style as ViewStyle]}
      {...rest}
    >
      <Text className={`text-base font-bold ${variant === 'primary' ? 'text-primaryForeground' : 'text-foreground'}`}>{title}</Text>
    </Pressable>
  );
}

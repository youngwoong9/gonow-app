import { Text, TextInput, TextInputProps, View } from 'react-native';
import { useThemeColors } from '@/src/hooks/useThemeColors';

type AppTextFieldProps = TextInputProps & {
  label?: string;
  error?: string;
};

export function AppTextField({ label, error, style, ...rest }: AppTextFieldProps) {
  const colors = useThemeColors();
  return (
    <View className="gap-1.5">
      {label ? <Text className="text-sm font-medium text-foreground">{label}</Text> : null}
      <TextInput
        placeholderTextColor={colors.mutedForeground}
        className={`border rounded-[10px] px-3 py-2.5 text-base text-foreground ${
          error ? 'border-destructive' : 'border-border'
        }`}
        style={style}
        {...rest}
      />
      {error ? <Text className="text-xs text-destructive">{error}</Text> : null}
    </View>
  );
}

import { Feather } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';

const DAYS = ['일', '월', '화', '수', '목', '금', '토'];

function getCalendarWeeks(year: number, month: number) {
  const firstDay = new Date(year, month - 1, 1).getDay();
  const daysInMonth = new Date(year, month, 0).getDate();
  const daysInPrevMonth = new Date(year, month - 1, 0).getDate();
  const days: { date: number; kind: 'prev' | 'cur' | 'next'; fullDate: string }[] = [];

  for (let i = firstDay - 1; i >= 0; i--) {
    const d = daysInPrevMonth - i;
    const pm = month === 1 ? 12 : month - 1;
    const py = month === 1 ? year - 1 : year;
    days.push({ date: d, kind: 'prev', fullDate: `${py}-${String(pm).padStart(2, '0')}-${String(d).padStart(2, '0')}` });
  }
  for (let i = 1; i <= daysInMonth; i++) {
    days.push({ date: i, kind: 'cur', fullDate: `${year}-${String(month).padStart(2, '0')}-${String(i).padStart(2, '0')}` });
  }
  const remaining = (7 - (days.length % 7)) % 7;
  const nm = month === 12 ? 1 : month + 1;
  const ny = month === 12 ? year + 1 : year;
  for (let i = 1; i <= remaining; i++) {
    days.push({ date: i, kind: 'next', fullDate: `${ny}-${String(nm).padStart(2, '0')}-${String(i).padStart(2, '0')}` });
  }

  const weeks: (typeof days)[] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return weeks;
}

interface Props {
  selectedDate: string;
  onSelectDate: (date: string) => void;
}

export default function MiniCalendar({ selectedDate, onSelectDate }: Props) {
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

  const initYear = selectedDate ? parseInt(selectedDate.split('-')[0]) : today.getFullYear();
  const initMonth = selectedDate ? parseInt(selectedDate.split('-')[1]) : today.getMonth() + 1;

  const [year, setYear] = useState(initYear);
  const [month, setMonth] = useState(initMonth);

  const weeks = getCalendarWeeks(year, month);

  const prevMonth = () => {
    if (month === 1) { setYear(y => y - 1); setMonth(12); }
    else setMonth(m => m - 1);
  };
  const nextMonth = () => {
    if (month === 12) { setYear(y => y + 1); setMonth(1); }
    else setMonth(m => m + 1);
  };

  return (
    <View className="px-2 pt-1 pb-3">
      <View className="flex-row items-center justify-between mb-3">
        <TouchableOpacity onPress={prevMonth} className="p-2">
          <Feather name="chevron-left" size={22} className="text-foreground" />
        </TouchableOpacity>
        <Text className="text-base font-bold text-foreground">{year}년 {month}월</Text>
        <TouchableOpacity onPress={nextMonth} className="p-2">
          <Feather name="chevron-right" size={22} className="text-foreground" />
        </TouchableOpacity>
      </View>

      <View className="flex-row mb-1">
        {DAYS.map((d, i) => (
          <Text
            key={d}
            className={`flex-1 text-center text-xs font-medium ${
              i === 0 ? 'text-destructive' : i === 6 ? 'text-personal' : 'text-mutedForeground'
            }`}
          >
            {d}
          </Text>
        ))}
      </View>

      {weeks.map((week, wi) => (
        <View key={wi} className="flex-row">
          {week.map((day, di) => {
            const isToday = day.fullDate === todayStr;
            const isSelected = day.fullDate === selectedDate;
            const isCur = day.kind === 'cur';
            const isSunCol = di === 0 && isCur && !isToday && !isSelected;
            const isSatCol = di === 6 && isCur && !isToday && !isSelected;
            return (
              <TouchableOpacity
                key={di}
                className="flex-1 items-center py-[3px]"
                onPress={() => { if (isCur) onSelectDate(day.fullDate); }}
                activeOpacity={isCur ? 0.7 : 1}
              >
                <View
                  className={`w-9 h-9 rounded-full items-center justify-center ${
                    isToday ? 'bg-primary' : isSelected ? 'bg-inverseSurface' : ''
                  }`}
                >
                  <Text
                    className={`text-[15px] font-normal ${
                      !isCur
                        ? 'text-muted'
                        : isToday
                          ? 'text-primaryForeground font-bold'
                          : isSelected
                            ? 'text-inverseText font-bold'
                            : isSunCol
                              ? 'text-destructive'
                              : isSatCol
                                ? 'text-personal'
                                : 'text-foreground'
                    }`}
                  >
                    {day.date}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>
      ))}
    </View>
  );
}

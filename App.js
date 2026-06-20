import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  SafeAreaView,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  FlatList,
  Modal,
  StyleSheet,
  StatusBar,
  Alert,
  Platform,
  ActivityIndicator,
  Dimensions,
  Animated,
  Easing,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import NfcManager, { NfcTech } from 'react-native-nfc-manager';

const { width, height } = Dimensions.get('window');

const STORAGE_KEY = '@habit_tracker_data_v1';

const THEME_COLORS = [
  '#6366F1', '#EC4899', '#F59E0B', '#10B981',
  '#3B82F6', '#EF4444', '#8B5CF6', '#14B8A6',
];
const EMOJIS = [
  '💪', '📚', '🏃', '💧', '🧘', '🥗', '😴', '✍️',
  '🎯', '🎸', '🧹', '💊', '🌅', '🚭', '💰', '🦷',
];
const DAYS_OF_WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

const toDateKey = (date) => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};
const todayKey = () => toDateKey(new Date());
const daysInMonth = (year, month) => new Date(year, month + 1, 0).getDate();
const parseDateKey = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
};

const calculateStats = (completions = {}) => {
  const dates = Object.keys(completions).filter((k) => completions[k]).sort();
  const total = dates.length;
  if (total === 0) return { current: 0, best: 0, total: 0 };
  let best = 1, run = 1;
  for (let i = 1; i < dates.length; i++) {
    const diff = (parseDateKey(dates[i]) - parseDateKey(dates[i - 1])) / 86400000;
    if (diff === 1) { run += 1; best = Math.max(best, run); } else run = 1;
  }
  let current = 0;
  let cursor = new Date();
  if (!completions[toDateKey(cursor)]) cursor.setDate(cursor.getDate() - 1);
  while (completions[toDateKey(cursor)]) {
    current += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return { current, best, total };
};

// ---------------------------------------------------------------------------
// STARFIELD
// ---------------------------------------------------------------------------
function Star({ delay, startX, startY, size, duration }) {
  const translateY = useRef(new Animated.Value(0)).current;
  const opacity = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.parallel([
          Animated.timing(opacity, { toValue: 0.8, duration: 1500, delay, useNativeDriver: true }),
          Animated.timing(translateY, { toValue: 40, duration, delay, easing: Easing.linear, useNativeDriver: true }),
        ]),
        Animated.timing(opacity, { toValue: 0, duration: 1500, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, []);
  return (
    <Animated.View
      style={{
        position: 'absolute', left: startX, top: startY, width: size, height: size,
        borderRadius: size / 2, backgroundColor: '#fff', opacity, transform: [{ translateY }],
      }}
    />
  );
}

function StarfieldBackground() {
  const stars = useRef(
    Array.from({ length: 45 }).map(() => ({
      startX: Math.random() * width,
      startY: Math.random() * height,
      size: Math.random() * 2 + 1,
      delay: Math.random() * 4000,
      duration: Math.random() * 6000 + 6000,
    }))
  ).current;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {stars.map((s, i) => <Star key={i} {...s} />)}
    </View>
  );
}

// ---------------------------------------------------------------------------
// BUBBLE BUTTON
// ---------------------------------------------------------------------------
function BubbleButton({ onPress, style, children, pulse = false }) {
  const scale = useRef(new Animated.Value(1)).current;
  const pulseAnim = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (pulse) {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 1.08, duration: 1000, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 1, duration: 1000, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        ])
      );
      loop.start();
      return () => loop.stop();
    }
  }, [pulse]);
  const handlePressIn = () => Animated.spring(scale, { toValue: 0.85, useNativeDriver: true }).start();
  const handlePressOut = () => Animated.spring(scale, { toValue: 1, friction: 3, tension: 200, useNativeDriver: true }).start();
  return (
    <TouchableOpacity activeOpacity={0.9} onPress={onPress} onPressIn={handlePressIn} onPressOut={handlePressOut}>
      <Animated.View style={[style, { transform: [{ scale: Animated.multiply(scale, pulseAnim) }] }]}>
        {children}
      </Animated.View>
    </TouchableOpacity>
  );
}

// ---------------------------------------------------------------------------
// MAIN APP
// ---------------------------------------------------------------------------
export default function App() {
  const [habits, setHabits] = useState([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState('dashboard');
  const [selectedHabitId, setSelectedHabitId] = useState(null);
  const [calendarDate, setCalendarDate] = useState(new Date());

  const [editorVisible, setEditorVisible] = useState(false);
  const [editingHabit, setEditingHabit] = useState(null);
  const [nfcScanning, setNfcScanning] = useState(false);
  const [waitingForTap, setWaitingForTap] = useState(false);

  const nfcSupported = useRef(false);
  const habitsRef = useRef(habits);
  useEffect(() => { habitsRef.current = habits; }, [habits]);

  useEffect(() => {
    initApp();
    return () => {
      NfcManager.cancelTechnologyRequest().catch(() => {});
    };
  }, []);

  const initApp = async () => {
    await loadHabits();
    await initNfc();
    await requestNotificationPermissions();
    setLoading(false);
  };

  const initNfc = async () => {
    try {
      const supported = await NfcManager.isSupported();
      nfcSupported.current = supported;
      if (supported) await NfcManager.start();
    } catch (e) {
      nfcSupported.current = false;
    }
  };

  const requestNotificationPermissions = async () => {
    const { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') await Notifications.requestPermissionsAsync();
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('habit-reminders', {
        name: 'Habit Reminders',
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 250, 250, 250],
      });
    }
  };

  const loadHabits = async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) setHabits(JSON.parse(raw));
    } catch (e) {}
  };

  const persist = useCallback(async (data) => {
    setHabits(data);
    habitsRef.current = data;
    try {
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch (e) {}
  }, []);

  const scanCard = async () => {
    if (!nfcSupported.current) {
      Alert.alert('NFC Unavailable', 'This device does not support NFC.');
      return null;
    }
    try {
      const enabled = await NfcManager.isEnabled();
      if (!enabled) {
        Alert.alert('NFC is Off', 'Please enable NFC in your phone settings, then try again.');
        return null;
      }
    } catch (e) {}
    try {
      await NfcManager.requestTechnology(NfcTech.NfcA);
      const tag = await NfcManager.getTag();
      const id = tag?.id || (tag?.ndefMessage ? JSON.stringify(tag.ndefMessage).slice(0, 32) : null);
      return id;
    } catch (e) {
      return null;
    } finally {
      NfcManager.cancelTechnologyRequest().catch(() => {});
    }
  };

  const handleRegisterCard = async (onRegistered) => {
    setNfcScanning(true);
    const tagId = await scanCard();
    setNfcScanning(false);
    if (!tagId) {
      Alert.alert('Scan Cancelled', 'No card detected. Try again.');
      return;
    }
    const taken = habitsRef.current.find((h) => h.cardId === tagId && h.id !== editingHabit?.id);
    if (taken) {
      Alert.alert('Card In Use', `This card is already linked to "${taken.name}".`);
      return;
    }
    onRegistered(tagId);
    Alert.alert('Success', 'NFC card registered! 🎉 Now press Save.');
  };

  const handleCheckInForActive = async (habit) => {
    if (!habit) {
      Alert.alert('No Habit', 'Create and select a habit first.');
      return;
    }
    if (!habit.cardId) {
      Alert.alert('No Card', 'This habit has no NFC card linked. Edit it to register one.');
      return;
    }
    const key = todayKey();
    if (habit.completions?.[key]) {
      Alert.alert(`${habit.emoji} ${habit.name}`, 'Already completed today! 🎉');
      return;
    }

    setWaitingForTap(true);
    const tagId = await scanCard();
    setWaitingForTap(false);

    if (!tagId) return;

    if (tagId !== habit.cardId) {
      Alert.alert('Wrong Card', `That card isn't linked to "${habit.name}".`);
      return;
    }

    const updated = habitsRef.current.map((h) => {
      if (h.id !== habit.id) return h;
      return { ...h, completions: { ...(h.completions || {}), [key]: true } };
    });
    await persist(updated);
    Alert.alert(`${habit.emoji} ${habit.name}`, "Today's goal complete! 🎉 Streak growing!");
  };

  const saveHabit = async (habitData) => {
    const current = habitsRef.current;
    let updated;
    if (habitData.id) {
      updated = current.map((h) => (h.id === habitData.id ? { ...h, ...habitData } : h));
    } else {
      const newHabit = { ...habitData, id: Date.now().toString(), completions: {}, createdAt: todayKey() };
      updated = [...current, newHabit];
    }
    await persist(updated);
    await scheduleReminder(habitData, updated);
    setEditorVisible(false);
    setEditingHabit(null);
  };

  const deleteHabit = (habitId) => {
    Alert.alert('Delete Habit', 'This cannot be undone. Continue?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: async () => {
          const habit = habitsRef.current.find((h) => h.id === habitId);
          if (habit?.notificationId) {
            await Notifications.cancelScheduledNotificationAsync(habit.notificationId).catch(() => {});
          }
          const updated = habitsRef.current.filter((h) => h.id !== habitId);
          await persist(updated);
          if (selectedHabitId === habitId) setSelectedHabitId(null);
        },
      },
    ]);
  };

  const undoToday = (habitId) => {
    const key = todayKey();
    Alert.alert('Undo Today', "Remove today's completion?", [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Undo', style: 'destructive',
        onPress: () => {
          const updated = habitsRef.current.map((h) => {
            if (h.id !== habitId) return h;
            const completions = { ...(h.completions || {}) };
            delete completions[key];
            return { ...h, completions };
          });
          persist(updated);
        },
      },
    ]);
  };

  const scheduleReminder = async (habit, currentList) => {
    if (!habit.reminderEnabled) {
      if (habit.notificationId) {
        await Notifications.cancelScheduledNotificationAsync(habit.notificationId).catch(() => {});
      }
      return;
    }
    if (habit.notificationId) {
      await Notifications.cancelScheduledNotificationAsync(habit.notificationId).catch(() => {});
    }
    try {
      const id = await Notifications.scheduleNotificationAsync({
        content: { title: `${habit.emoji} ${habit.name}`, body: 'Tap your card to complete this habit today!' },
        trigger: { hour: habit.reminderHour ?? 9, minute: habit.reminderMinute ?? 0, repeats: true, channelId: 'habit-reminders' },
      });
      const updated = (currentList || habitsRef.current).map((h) =>
        h.id === habit.id ? { ...h, notificationId: id } : h
      );
      persist(updated);
    } catch (e) {}
  };

  if (loading) {
    return (
      <View style={styles.loadingContainer}>
        <StarfieldBackground />
        <ActivityIndicator size="large" color="#6366F1" />
        <Text style={styles.loadingText}>Loading your habits…</Text>
      </View>
    );
  }

  const selectedHabit = habits.find((h) => h.id === selectedHabitId) || habits[0];

  return (
    <View style={styles.container}>
      <StarfieldBackground />
      <SafeAreaView style={{ flex: 1 }}>
        <StatusBar barStyle="light-content" backgroundColor="#0B1120" />

        <View style={styles.header}>
          <Text style={styles.headerTitle}>
            {view === 'dashboard' ? 'Dashboard' : 'Cards'}
          </Text>
          <View style={styles.nfcBadge}>
            <View style={[styles.nfcDot, nfcSupported.current && styles.nfcDotActive]} />
            <Text style={styles.nfcBadgeText}>{nfcSupported.current ? 'NFC Ready' : 'No NFC'}</Text>
          </View>
        </View>

        <View style={{ flex: 1 }}>
          {view === 'dashboard' ? (
            <DashboardView
              habits={habits}
              selectedHabit={selectedHabit}
              onSelectHabit={setSelectedHabitId}
              calendarDate={calendarDate}
              setCalendarDate={setCalendarDate}
              onCheckIn={handleCheckInForActive}
              waitingForTap={waitingForTap}
            />
          ) : (
            <CardsView
              habits={habits}
              onEdit={(h) => { setEditingHabit(h); setEditorVisible(true); }}
              onDelete={deleteHabit}
              onUndoToday={undoToday}
              onAdd={() => { setEditingHabit(null); setEditorVisible(true); }}
            />
          )}
        </View>

        {/* Creator credit — bottom right */}
        <Text style={styles.credit}>created by Harinand.as</Text>

        <View style={styles.bottomNav}>
          <BubbleButton onPress={() => setView('dashboard')} style={styles.navBtnInner}>
            <Text style={[styles.navIcon, view === 'dashboard' && styles.navIconActive]}>📊</Text>
            <Text style={[styles.navLabel, view === 'dashboard' && styles.navLabelActive]}>Insights</Text>
          </BubbleButton>
          <BubbleButton onPress={() => setView('cards')} style={styles.navBtnInner}>
            <Text style={[styles.navIcon, view === 'cards' && styles.navIconActive]}>🎴</Text>
            <Text style={[styles.navLabel, view === 'cards' && styles.navLabelActive]}>Cards</Text>
          </BubbleButton>
        </View>

        <HabitEditor
          visible={editorVisible}
          habit={editingHabit}
          onClose={() => { setEditorVisible(false); setEditingHabit(null); }}
          onSave={saveHabit}
          onRegisterCard={handleRegisterCard}
          nfcScanning={nfcScanning}
        />
      </SafeAreaView>
    </View>
  );
}

// ---------------------------------------------------------------------------
// DAY CELL
// ---------------------------------------------------------------------------
function AnimatedDay({ day, done, isToday, color }) {
  const scale = useRef(new Animated.Value(0.9)).current;
  const pulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    Animated.spring(scale, { toValue: 1, friction: 5, tension: 120, useNativeDriver: true }).start();
    if (isToday && !done) {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulse, { toValue: 1.12, duration: 800, useNativeDriver: true }),
          Animated.timing(pulse, { toValue: 1, duration: 800, useNativeDriver: true }),
        ])
      );
      loop.start();
      return () => loop.stop();
    }
  }, [isToday, done]);
  return (
    <View style={styles.dayCell}>
      <Animated.View
        style={[
          styles.dayInner,
          done && { backgroundColor: color },
          isToday && styles.dayToday,
          { transform: [{ scale: Animated.multiply(scale, isToday && !done ? pulse : 1) }] },
        ]}
      >
        <Text style={[styles.dayText, done && { color: '#fff', fontWeight: '700' }, isToday && { fontWeight: '800' }]}>
          {day}
        </Text>
      </Animated.View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// HEATMAP
// ---------------------------------------------------------------------------
function HeatCell({ done, color, isToday, delay }) {
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(anim, { toValue: 1, duration: 300, delay, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, []);
  return (
    <Animated.View
      style={[
        styles.heatCell,
        done ? { backgroundColor: color } : styles.heatCellEmpty,
        isToday && styles.heatToday,
        { transform: [{ scale: anim }], opacity: anim },
      ]}
    />
  );
}

function YearHeatmap({ habit }) {
  const today = new Date();
  const start = new Date(today);
  start.setDate(start.getDate() - 364);
  start.setDate(start.getDate() - start.getDay());
  const weeks = [];
  let cursor = new Date(start);
  const monthLabels = [];
  let lastMonth = -1;
  for (let w = 0; w < 53; w++) {
    const days = [];
    for (let d = 0; d < 7; d++) { days.push(new Date(cursor)); cursor.setDate(cursor.getDate() + 1); }
    if (days[0].getMonth() !== lastMonth) { lastMonth = days[0].getMonth(); monthLabels.push({ label: MONTHS[lastMonth].slice(0, 3) }); }
    else monthLabels.push(null);
    weeks.push(days);
  }
  return (
    <View style={styles.heatWrap}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingRight: 16 }}>
        <View>
          <View style={styles.monthLabelRow}>
            {monthLabels.map((m, i) => (
              <View key={i} style={styles.monthLabelCell}>{m && <Text style={styles.monthLabelText}>{m.label}</Text>}</View>
            ))}
          </View>
          <View style={{ flexDirection: 'row' }}>
            {weeks.map((week, wi) => (
              <View key={wi} style={styles.heatColumn}>
                {week.map((date, di) => {
                  const key = toDateKey(date);
                  if (date > today) return <View key={di} style={styles.heatCellHidden} />;
                  return <HeatCell key={di} done={!!habit.completions?.[key]} color={habit.color} isToday={key === todayKey()} delay={(wi * 7 + di) * 1.5} />;
                })}
              </View>
            ))}
          </View>
        </View>
      </ScrollView>
      <View style={styles.legend}>
        <Text style={styles.legendText}>Less</Text>
        <View style={[styles.legendBox, styles.heatCellEmpty]} />
        <View style={[styles.legendBox, { backgroundColor: habit.color, opacity: 0.4 }]} />
        <View style={[styles.legendBox, { backgroundColor: habit.color, opacity: 0.7 }]} />
        <View style={[styles.legendBox, { backgroundColor: habit.color }]} />
        <Text style={styles.legendText}>More</Text>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// DASHBOARD
// ---------------------------------------------------------------------------
function DashboardView({ habits, selectedHabit, onSelectHabit, calendarDate, setCalendarDate, onCheckIn, waitingForTap }) {
  const [viewMode, setViewMode] = useState('month');

  if (habits.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyEmoji}>🌠</Text>
        <Text style={styles.emptyText}>No habits yet</Text>
        <Text style={styles.emptySub}>Go to the Cards tab to create your first habit and register an NFC card.</Text>
      </View>
    );
  }

  const active = selectedHabit;
  const stats = calculateStats(active.completions);
  const year = calendarDate.getFullYear();
  const month = calendarDate.getMonth();
  const firstDay = new Date(year, month, 1).getDay();
  const totalDays = daysInMonth(year, month);
  const cells = [];
  for (let i = 0; i < firstDay; i++) cells.push(null);
  for (let d = 1; d <= totalDays; d++) cells.push(d);
  const changeMonth = (delta) => setCalendarDate(new Date(year, month + delta, 1));

  const doneToday = !!active.completions?.[todayKey()];

  return (
    <ScrollView style={styles.body} contentContainerStyle={{ paddingBottom: 20 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipRow} contentContainerStyle={{ paddingHorizontal: 16 }}>
        {habits.map((h) => {
          const isActive = h.id === active.id;
          return (
            <TouchableOpacity key={h.id} onPress={() => onSelectHabit(h.id)} style={[styles.chip, { borderColor: h.color }, isActive && { backgroundColor: h.color }]}>
              <Text style={styles.chipEmoji}>{h.emoji}</Text>
              <Text style={[styles.chipText, isActive && { color: '#fff', fontWeight: '700' }]}>{h.name}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      <View style={styles.statsRow}>
        <StatCard label="Current" value={stats.current} suffix="🔥" color={active.color} />
        <StatCard label="Best" value={stats.best} suffix="🏆" color={active.color} />
        <StatCard label="Total" value={stats.total} suffix="✅" color={active.color} />
      </View>

      <View style={{ paddingHorizontal: 16, marginBottom: 16 }}>
        <BubbleButton
          onPress={() => onCheckIn(active)}
          style={[styles.checkInBtn, { backgroundColor: doneToday ? '#1E293B' : active.color }]}
          pulse={!doneToday}
        >
          <Text style={styles.checkInText}>
            {doneToday ? '✅ Completed Today' : waitingForTap ? '📡 Tap your card now…' : '📲 Tap Card to Complete Today'}
          </Text>
        </BubbleButton>
      </View>

      <View style={styles.toggleWrap}>
        <View style={styles.toggleTrack}>
          <TouchableOpacity style={[styles.toggleOption, viewMode === 'month' && { backgroundColor: active.color }]} onPress={() => setViewMode('month')}>
            <Text style={[styles.toggleOptionText, viewMode === 'month' && styles.toggleOptionTextActive]}>📅 Month</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.toggleOption, viewMode === 'year' && { backgroundColor: active.color }]} onPress={() => setViewMode('year')}>
            <Text style={[styles.toggleOptionText, viewMode === 'year' && styles.toggleOptionTextActive]}>🔥 Year</Text>
          </TouchableOpacity>
        </View>
      </View>

      {viewMode === 'month' ? (
        <>
          <View style={styles.calHeader}>
            <TouchableOpacity onPress={() => changeMonth(-1)} style={styles.calNav}><Text style={styles.calNavText}>‹</Text></TouchableOpacity>
            <Text style={styles.calTitle}>{MONTHS[month]} {year}</Text>
            <TouchableOpacity onPress={() => changeMonth(1)} style={styles.calNav}><Text style={styles.calNavText}>›</Text></TouchableOpacity>
          </View>
          <View style={styles.weekRow}>
            {DAYS_OF_WEEK.map((d) => <Text key={d} style={styles.weekLabel}>{d}</Text>)}
          </View>
          <View style={styles.calGrid}>
            {cells.map((day, idx) => {
              if (day === null) return <View key={`e${idx}`} style={styles.dayCell} />;
              const dateKey = toDateKey(new Date(year, month, day));
              return <AnimatedDay key={dateKey} day={day} done={!!active.completions?.[dateKey]} isToday={dateKey === todayKey()} color={active.color} />;
            })}
          </View>
          <Text style={styles.hint}>🔒 Only today can be marked, and only with your NFC card.</Text>
        </>
      ) : (
        <>
          <Text style={styles.yearTitle}>Last 12 months</Text>
          <YearHeatmap habit={active} />
          <Text style={styles.hint}>🔒 Each square = a day. Filled via NFC card taps. 🔥</Text>
        </>
      )}
    </ScrollView>
  );
}

function StatCard({ label, value, suffix, color }) {
  return (
    <View style={[styles.statCard, { borderTopColor: color }]}>
      <Text style={styles.statValue}>{value} <Text style={styles.statSuffix}>{suffix}</Text></Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// CARDS
// ---------------------------------------------------------------------------
function CardsView({ habits, onEdit, onDelete, onUndoToday, onAdd }) {
  return (
    <View style={styles.body}>
      <FlatList
        data={habits}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ padding: 16, paddingBottom: 100 }}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyEmoji}>🎴</Text>
            <Text style={styles.emptyText}>No cards yet</Text>
            <Text style={styles.emptySub}>Tap the glowing + button to add your first habit card.</Text>
          </View>
        }
        renderItem={({ item }) => {
          const stats = calculateStats(item.completions);
          const doneToday = !!item.completions?.[todayKey()];
          return (
            <TouchableOpacity activeOpacity={0.9} onLongPress={() => onUndoToday(item.id)} style={[styles.cardItem, { borderLeftColor: item.color }]}>
              <View style={styles.cardItemLeft}>
                <Text style={styles.cardEmoji}>{item.emoji}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardName}>{item.name}</Text>
                  <Text style={styles.cardMeta}>{item.cardId ? '🔗 Card linked' : '⚠️ No card'} · 🔥 {stats.current} day</Text>
                  <Text style={[styles.cardToday, { color: doneToday ? '#10B981' : '#64748B' }]}>{doneToday ? '✅ Done today' : '○ Not done today'}</Text>
                  {item.reminderEnabled && (
                    <Text style={styles.cardReminder}>⏰ {String(item.reminderHour).padStart(2, '0')}:{String(item.reminderMinute).padStart(2, '0')}</Text>
                  )}
                </View>
              </View>
              <View style={styles.cardActions}>
                <TouchableOpacity onPress={() => onEdit(item)} style={styles.cardActionBtn}><Text style={styles.cardActionText}>✏️</Text></TouchableOpacity>
                <TouchableOpacity onPress={() => onDelete(item.id)} style={styles.cardActionBtn}><Text style={styles.cardActionText}>🗑️</Text></TouchableOpacity>
              </View>
            </TouchableOpacity>
          );
        }}
      />
      <View style={styles.fabWrap}>
        <BubbleButton onPress={onAdd} style={styles.fab} pulse>
          <Text style={styles.fabText}>＋</Text>
        </BubbleButton>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// EDITOR
// ---------------------------------------------------------------------------
function HabitEditor({ visible, habit, onClose, onSave, onRegisterCard, nfcScanning }) {
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState(EMOJIS[0]);
  const [color, setColor] = useState(THEME_COLORS[0]);
  const [cardId, setCardId] = useState(null);
  const [reminderEnabled, setReminderEnabled] = useState(false);
  const [reminderHour, setReminderHour] = useState('9');
  const [reminderMinute, setReminderMinute] = useState('0');

  useEffect(() => {
    if (habit) {
      setName(habit.name || ''); setEmoji(habit.emoji || EMOJIS[0]); setColor(habit.color || THEME_COLORS[0]);
      setCardId(habit.cardId || null); setReminderEnabled(!!habit.reminderEnabled);
      setReminderHour(String(habit.reminderHour ?? 9)); setReminderMinute(String(habit.reminderMinute ?? 0));
    } else {
      setName(''); setEmoji(EMOJIS[0]); setColor(THEME_COLORS[0]); setCardId(null);
      setReminderEnabled(false); setReminderHour('9'); setReminderMinute('0');
    }
  }, [habit, visible]);

  const handleSave = () => {
    if (!name.trim()) { Alert.alert('Name Required', 'Please enter a habit name.'); return; }
    const h = Math.min(23, Math.max(0, parseInt(reminderHour, 10) || 0));
    const m = Math.min(59, Math.max(0, parseInt(reminderMinute, 10) || 0));
    onSave({ id: habit?.id, name: name.trim(), emoji, color, cardId, reminderEnabled, reminderHour: h, reminderMinute: m, completions: habit?.completions || {}, notificationId: habit?.notificationId });
  };

  return (
    <Modal visible={visible} animationType="slide" transparent>
      <View style={styles.modalOverlay}>
        <View style={styles.modalCard}>
          <ScrollView showsVerticalScrollIndicator={false}>
            <Text style={styles.modalTitle}>{habit ? 'Edit Habit' : 'New Habit'}</Text>
            <Text style={styles.fieldLabel}>Name</Text>
            <TextInput style={styles.input} value={name} onChangeText={setName} placeholder="e.g. Morning Workout" placeholderTextColor="#64748B" />
            <Text style={styles.fieldLabel}>Emoji</Text>
            <View style={styles.pickerGrid}>
              {EMOJIS.map((e) => (
                <TouchableOpacity key={e} style={[styles.emojiOption, emoji === e && { backgroundColor: color }]} onPress={() => setEmoji(e)}>
                  <Text style={styles.emojiOptionText}>{e}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={styles.fieldLabel}>Theme Color</Text>
            <View style={styles.pickerGrid}>
              {THEME_COLORS.map((c) => (
                <TouchableOpacity key={c} style={[styles.colorOption, { backgroundColor: c }, color === c && styles.colorOptionSelected]} onPress={() => setColor(c)} />
              ))}
            </View>
            <Text style={styles.fieldLabel}>NFC Card</Text>
            <TouchableOpacity style={[styles.nfcButton, { borderColor: color }]} onPress={() => onRegisterCard(setCardId)} disabled={nfcScanning}>
              <Text style={[styles.nfcButtonText, { color }]}>
                {nfcScanning ? '📡 Hold card to phone now…' : cardId ? '🔗 Card Linked — Tap to Re-register' : '📲 Register NFC Card'}
              </Text>
            </TouchableOpacity>
            {cardId && <Text style={styles.cardIdText}>ID: {String(cardId).slice(0, 24)}</Text>}
            <View style={styles.reminderRow}>
              <Text style={styles.fieldLabel}>Daily Reminder</Text>
              <TouchableOpacity style={[styles.toggle, reminderEnabled && { backgroundColor: color }]} onPress={() => setReminderEnabled(!reminderEnabled)}>
                <View style={[styles.toggleKnob, reminderEnabled && styles.toggleKnobOn]} />
              </TouchableOpacity>
            </View>
            {reminderEnabled && (
              <View style={styles.timeRow}>
                <TextInput style={styles.timeInput} value={reminderHour} onChangeText={setReminderHour} keyboardType="number-pad" maxLength={2} placeholder="HH" placeholderTextColor="#64748B" />
                <Text style={styles.timeColon}>:</Text>
                <TextInput style={styles.timeInput} value={reminderMinute} onChangeText={setReminderMinute} keyboardType="number-pad" maxLength={2} placeholder="MM" placeholderTextColor="#64748B" />
                <Text style={styles.timeHint}>(24-hour)</Text>
              </View>
            )}
            <View style={styles.modalButtons}>
              <TouchableOpacity style={[styles.modalBtn, styles.cancelBtn]} onPress={onClose}>
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <BubbleButton onPress={handleSave} style={[styles.modalBtn, { backgroundColor: color }]}>
                <Text style={styles.saveBtnText}>Save</Text>
              </BubbleButton>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// STYLES
// ---------------------------------------------------------------------------
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0B1120' },
  loadingContainer: { flex: 1, backgroundColor: '#0B1120', justifyContent: 'center', alignItems: 'center' },
  loadingText: { color: '#94A3B8', marginTop: 12, fontSize: 15 },

  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 14 },
  headerTitle: { color: '#fff', fontSize: 26, fontWeight: '800' },
  nfcBadge: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(30,41,59,0.7)', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20 },
  nfcDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#64748B', marginRight: 6 },
  nfcDotActive: { backgroundColor: '#10B981' },
  nfcBadgeText: { color: '#CBD5E1', fontSize: 12, fontWeight: '600' },

  body: { flex: 1 },

  empty: { alignItems: 'center', padding: 40, marginTop: 80 },
  emptyEmoji: { fontSize: 64, marginBottom: 16 },
  emptyText: { color: '#fff', fontSize: 20, fontWeight: '700' },
  emptySub: { color: '#94A3B8', fontSize: 14, textAlign: 'center', marginTop: 8, lineHeight: 20 },

  chipRow: { marginVertical: 14, maxHeight: 50 },
  chip: { flexDirection: 'row', alignItems: 'center', borderWidth: 2, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8, marginRight: 10, backgroundColor: 'rgba(30,41,59,0.6)' },
  chipEmoji: { fontSize: 16, marginRight: 6 },
  chipText: { color: '#CBD5E1', fontSize: 14 },

  statsRow: { flexDirection: 'row', paddingHorizontal: 16, gap: 12, marginBottom: 16 },
  statCard: { flex: 1, backgroundColor: 'rgba(30,41,59,0.7)', borderRadius: 16, padding: 16, alignItems: 'center', borderTopWidth: 4 },
  statValue: { color: '#fff', fontSize: 26, fontWeight: '800' },
  statSuffix: { fontSize: 16 },
  statLabel: { color: '#94A3B8', fontSize: 12, marginTop: 4 },

  checkInBtn: { padding: 16, borderRadius: 16, alignItems: 'center', elevation: 4, shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } },
  checkInText: { color: '#fff', fontWeight: '800', fontSize: 16 },

  toggleWrap: { paddingHorizontal: 16, marginBottom: 16 },
  toggleTrack: { flexDirection: 'row', backgroundColor: 'rgba(30,41,59,0.7)', borderRadius: 12, padding: 4 },
  toggleOption: { flex: 1, paddingVertical: 10, borderRadius: 9, alignItems: 'center' },
  toggleOptionText: { color: '#94A3B8', fontWeight: '600', fontSize: 14 },
  toggleOptionTextActive: { color: '#fff', fontWeight: '700' },

  calHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 24, marginBottom: 12 },
  calTitle: { color: '#fff', fontSize: 18, fontWeight: '700' },
  calNav: { width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(30,41,59,0.7)', justifyContent: 'center', alignItems: 'center' },
  calNavText: { color: '#fff', fontSize: 24, fontWeight: '700' },

  weekRow: { flexDirection: 'row', paddingHorizontal: 12, marginBottom: 6 },
  weekLabel: { flex: 1, textAlign: 'center', color: '#64748B', fontSize: 12, fontWeight: '600' },
  calGrid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12 },
  dayCell: { width: `${100 / 7}%`, aspectRatio: 1, justifyContent: 'center', alignItems: 'center', padding: 3 },
  dayInner: { width: '100%', height: '100%', borderRadius: 10, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(30,41,59,0.6)' },
  dayToday: { borderWidth: 2, borderColor: '#6366F1' },
  dayText: { color: '#CBD5E1', fontSize: 14 },

  yearTitle: { color: '#fff', fontSize: 16, fontWeight: '700', paddingHorizontal: 16, marginBottom: 12 },
  heatWrap: { paddingLeft: 16 },
  monthLabelRow: { flexDirection: 'row', marginBottom: 4 },
  monthLabelCell: { width: 15, alignItems: 'flex-start' },
  monthLabelText: { color: '#64748B', fontSize: 9 },
  heatColumn: { flexDirection: 'column' },
  heatCell: { width: 12, height: 12, borderRadius: 3, margin: 1.5 },
  heatCellEmpty: { backgroundColor: 'rgba(30,41,59,0.8)' },
  heatCellHidden: { width: 12, height: 12, margin: 1.5 },
  heatToday: { borderWidth: 1.5, borderColor: '#fff' },
  legend: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', paddingRight: 24, marginTop: 12, gap: 4 },
  legendBox: { width: 12, height: 12, borderRadius: 3 },
  legendText: { color: '#64748B', fontSize: 11, marginHorizontal: 4 },

  hint: { color: '#64748B', fontSize: 12, textAlign: 'center', marginTop: 20, paddingHorizontal: 32, lineHeight: 18 },

  credit: { textAlign: 'right', color: '#475569', fontSize: 11, fontWeight: '600', paddingRight: 18, paddingBottom: 4, fontStyle: 'italic' },

  bottomNav: { flexDirection: 'row', justifyContent: 'space-around', backgroundColor: 'rgba(15,23,42,0.95)', borderTopWidth: 1, borderTopColor: 'rgba(51,65,85,0.5)', paddingTop: 10, paddingBottom: 14 },
  navBtnInner: { alignItems: 'center', paddingVertical: 4, paddingHorizontal: 32 },
  navIcon: { fontSize: 22, opacity: 0.5 },
  navIconActive: { opacity: 1 },
  navLabel: { color: '#64748B', fontSize: 11, marginTop: 2 },
  navLabelActive: { color: '#fff', fontWeight: '700' },

  cardItem: { backgroundColor: 'rgba(30,41,59,0.7)', borderRadius: 16, padding: 16, marginBottom: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderLeftWidth: 5 },
  cardItemLeft: { flexDirection: 'row', alignItems: 'center', flex: 1 },
  cardEmoji: { fontSize: 32, marginRight: 14 },
  cardName: { color: '#fff', fontSize: 17, fontWeight: '700' },
  cardMeta: { color: '#94A3B8', fontSize: 12, marginTop: 4 },
  cardToday: { fontSize: 12, marginTop: 2, fontWeight: '600' },
  cardReminder: { color: '#818CF8', fontSize: 12, marginTop: 2 },
  cardActions: { flexDirection: 'row' },
  cardActionBtn: { width: 40, height: 40, justifyContent: 'center', alignItems: 'center' },
  cardActionText: { fontSize: 20 },

  fabWrap: { position: 'absolute', bottom: 24, right: 24 },
  fab: { width: 64, height: 64, borderRadius: 32, backgroundColor: '#6366F1', justifyContent: 'center', alignItems: 'center', elevation: 8, shadowColor: '#6366F1', shadowOpacity: 0.6, shadowRadius: 12, shadowOffset: { width: 0, height: 0 } },
  fabText: { color: '#fff', fontSize: 36, fontWeight: '300', marginTop: -2 },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' },
  modalCard: { backgroundColor: '#1E293B', borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, maxHeight: '90%' },
  modalTitle: { color: '#fff', fontSize: 22, fontWeight: '800', marginBottom: 20 },
  fieldLabel: { color: '#CBD5E1', fontSize: 14, fontWeight: '600', marginBottom: 8, marginTop: 12 },
  input: { backgroundColor: '#0F172A', borderRadius: 12, padding: 14, color: '#fff', fontSize: 16 },
  pickerGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  emojiOption: { width: 48, height: 48, borderRadius: 12, backgroundColor: '#0F172A', justifyContent: 'center', alignItems: 'center' },
  emojiOptionText: { fontSize: 22 },
  colorOption: { width: 44, height: 44, borderRadius: 22, borderWidth: 3, borderColor: 'transparent' },
  colorOptionSelected: { borderColor: '#fff' },
  nfcButton: { borderWidth: 2, borderRadius: 12, padding: 16, alignItems: 'center', backgroundColor: '#0F172A' },
  nfcButtonText: { fontSize: 15, fontWeight: '700' },
  cardIdText: { color: '#64748B', fontSize: 11, marginTop: 6 },
  reminderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  toggle: { width: 52, height: 30, borderRadius: 15, backgroundColor: '#475569', padding: 3, marginTop: 12 },
  toggleKnob: { width: 24, height: 24, borderRadius: 12, backgroundColor: '#fff' },
  toggleKnobOn: { alignSelf: 'flex-end' },
  timeRow: { flexDirection: 'row', alignItems: 'center', marginTop: 12 },
  timeInput: { backgroundColor: '#0F172A', borderRadius: 10, padding: 12, color: '#fff', fontSize: 18, width: 60, textAlign: 'center' },
  timeColon: { color: '#fff', fontSize: 24, marginHorizontal: 8 },
  timeHint: { color: '#64748B', fontSize: 12, marginLeft: 12 },
  modalButtons: { flexDirection: 'row', gap: 12, marginTop: 28 },
  modalBtn: { flex: 1, padding: 16, borderRadius: 12, alignItems: 'center' },
  cancelBtn: { backgroundColor: '#334155' },
  cancelBtnText: { color: '#CBD5E1', fontWeight: '700', fontSize: 16 },
  saveBtnText: { color: '#fff', fontWeight: '700', fontSize: 16 },
});
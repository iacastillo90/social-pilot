# Lógica del firmware en la PC (sin ESP-IDF), con ASan y UBSan. Hace falta gcc o clang.
CFLAGS ?= -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize=address,undefined -fno-sanitize-recover=undefined
MAIN := ../../main
LOGIC := $(addprefix $(MAIN)/,app_logic.c voice_rx.c play_queue.c reminders.c ui_model.c face.c proto.c)
HDRS := $(wildcard $(MAIN)/*.h) fake_device.h
INC := -I$(MAIN) -isystem third_party/cJSON
BINS := test_proto test_play_queue test_device
all: test
test_proto: test_proto.c $(addprefix $(MAIN)/,proto.c reminders.c face.c) $(HDRS)
	$(CC) $(CFLAGS) -o $@ $(filter %.c,$^) -lm
test_play_queue: test_play_queue.c $(MAIN)/play_queue.c $(HDRS)
	$(CC) $(CFLAGS) -pthread -o $@ $(filter %.c,$^)
cJSON.o: third_party/cJSON/cJSON.c third_party/cJSON/cJSON.h
	$(CC) $(filter-out -Werror,$(CFLAGS)) -c -o $@ $<
test_device: test_device.c fake_device.c $(LOGIC) cJSON.o $(HDRS)
	$(CC) $(CFLAGS) $(INC) -o $@ $(filter %.c %.o,$^) -lm
# El equipo que usa `corepack pnpm sim:device`.
# Se arma aparte y se mueve: dos corridas a la vez no se pisan.
sim_device: sim_device.c fake_device.c $(LOGIC) cJSON.o $(HDRS)
	$(CC) $(CFLAGS) $(INC) -o $@.$$$$ $(filter %.c %.o,$^) -lm && mv $@.$$$$ $@
test: $(BINS)
	./test_proto
	./test_play_queue
	./test_device
clean:
	rm -f $(BINS) sim_device *.o
.PHONY: all test clean

import csv
import os
from datetime import datetime
import requests
from requests.auth import HTTPBasicAuth
from xml.etree import ElementTree as ET
from collections import defaultdict
import re

# Active Sprint To-do list IDs
ACTIVE_TODO_LIST_IDS = [
    "32108375", #s193 sprint bugs
    "32108374", #s193 sprint tasks
    "32100581", #s192 sprint bugs
    "32098764", #s192 sprint tasks
    "32092724", #s191 sprint bugs
    "32092723", #s191 sprint tasks
    "32084551", #s190 sprint tasks
    "32084085", #s190 sprint bugs
    "32077390", #s189 sprint tasks
    "32077389", #s189 sprint bugs
    "31853918" # Team training
]

def parse_time_duration(start_str, end_str):
    start = datetime.strptime(start_str, "%H:%M")
    end = datetime.strptime(end_str, "%H:%M")
    duration = (end - start).total_seconds() / 3600
    return duration

def create_basecamp_time_entry(entry_date, hours, description, project_id, todo_id, auth, basecamp_user_id):
    url = f"https://jintech.basecamphq.com/todo_items/{todo_id}/time_entries.xml"
    xml_data = f"""<time-entry>
        <date>{entry_date}</date>
        <hours>{hours:.2f}</hours>
        <description>{description}</description>
        <person-id>{basecamp_user_id}</person-id>
    </time-entry>"""
    headers = {'Content-Type': 'application/xml'}
    response = requests.post(url, data=xml_data, auth=auth, headers=headers)
    return response

def get_todo_id(ticket_number, auth):
    for todo_list_id in ACTIVE_TODO_LIST_IDS:
        todo_url = f"https://jintech.basecamphq.com/todo_lists/{todo_list_id}/todo_items.xml"
        todo_response = requests.get(todo_url, auth=auth)
        if todo_response.status_code != 200:
            print(f"⚠️ Failed to fetch To-dos from list {todo_list_id}. Status: {todo_response.status_code}")
            continue
        todo_root = ET.fromstring(todo_response.text)
        for todo in todo_root.findall("todo-item"):
            title = todo.find("content").text
            todo_id = todo.find("id").text
            if ticket_number in title:
                print(f"✅ Matched {ticket_number} to To-do ID: {todo_id}")
                return todo_id
    print(f"❌ No matching To-do found for {ticket_number} in active sprints.")
    return None

def parse_date(raw_date):
    """Convert '22/04/25' to '2025-04-22'"""
    return datetime.strptime(raw_date, "%d/%m/%y").strftime("%Y-%m-%d")

def main():
    project_id = "12943248"  # Oliver project ID
    basecamp_user_id = "12971969"
    auth = HTTPBasicAuth('37e9ba11b3b988d006e7dbf201f2c0677fefa463', "X")

    csv_file = "entries.csv"
    temp_file = "entries_temp.csv"
    remaining_entries = []

    current_date = None
    current_original_date = None
    reverse_date_lookup = {}
    total_success = 0

    import re

    date_re = re.compile(r'^\s*\d{2}/\d{2}/\d{2}\s*$')

    with open(csv_file, 'r', encoding="utf-8") as f:
        current_date = None
        current_original_date = None
        reverse_date_lookup = {}
        remaining_entries = []
        total_success = 0

        for raw_line in f:
            line = raw_line.rstrip("\n")
            if line.strip() == "":
                continue

            # Detect date header lines like 08/10/25 (allow spaces)
            if date_re.match(line):
                current_original_date = line.strip()
                try:
                    current_date = parse_date(current_original_date)
                    print(f"\n📅 Processing date: {current_date}")
                except ValueError:
                    print(f"⚠️ Skipping invalid date line: {line}")
                    current_date = None
                continue

            if current_date is None:
                print(f"⚠️ Skipping entry as no date has been set yet: {line!r}")
                continue

            # Robust splitting: split on any whitespace but only into max 3 parts:
            # start_time, end_time, and the rest (ticket - description)
            parts = line.strip().split(None, 2)  # split by any whitespace, max 3 parts
            if len(parts) < 3:
                print(f"⚠️ Skipping invalid row (couldn't split into 3 parts): {line!r}")
                continue

            start_time, end_time, ticket_part = parts

            try:
                ticket_info, _, description = ticket_part.partition(' - ')
                ticket_number = ticket_info.replace(' ', '-')

                # Store original raw line for later grouping if it fails
                reverse_date_lookup[line] = current_original_date

                todo_id = get_todo_id(ticket_number, auth)
                if not todo_id:
                    remaining_entries.append(line)
                    continue

                duration = parse_time_duration(start_time, end_time)
                full_description = f"{description}"

                response = create_basecamp_time_entry(
                    entry_date=current_date,
                    hours=duration,
                    description=full_description,
                    project_id=project_id,
                    todo_id=todo_id,
                    auth=auth,
                    basecamp_user_id=basecamp_user_id
                )

                if response.status_code == 201:
                    print(f"✅ Logged {duration:.2f}h for {ticket_number} on {current_date}")
                    total_success += 1
                else:
                    print(f"❌ Failed to log for {ticket_number}. Status: {response.status_code}")
                    remaining_entries.append(line)

            except Exception as e:
                print(f"❌ Error processing line {line!r}: {str(e)}")
                remaining_entries.append(line)


    # Group remaining entries by original date (using raw line keys)
    grouped_entries = defaultdict(list)
    for raw_line in remaining_entries:
        original_date = reverse_date_lookup.get(raw_line, "Unknown Date")
        grouped_entries[original_date].append(raw_line)

    # Write failed entries back with date headers (preserve formatting)
    with open(temp_file, 'w', encoding="utf-8", newline='') as f:
        for date, lines in grouped_entries.items():
            f.write(f"{date}\n")
            for l in lines:
                f.write(f"{l}\n")


    os.replace(temp_file, csv_file)

    print(f"\n🎉 Completed! Successfully logged {total_success} entries.")

if __name__ == "__main__":
    main()

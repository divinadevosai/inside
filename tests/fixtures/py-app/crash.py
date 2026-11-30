def find_team(teams, team_id):
    for t in teams:
        if t["id"] == team_id:
            return t


def greeting(user, teams):
    team = find_team(teams, user["team"])
    return "Welcome to " + team["name"]


teams = [{"id": 1, "name": "Design"}]
print(greeting({"name": "Ava", "team": 1}, teams))
print(greeting({"name": "Cal", "team": 9}, teams))
